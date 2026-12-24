import { eventSyncApi } from './api';
import { SESSION_REVOKED_CODES } from './syncEngine';
import { createSessionProbe } from './guestRecovery';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import * as MediaLibrary from 'expo-media-library/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Platform } from 'react-native';
import {
  mobileSyncEngine,
  notifySessionRevoked,
  requestMediaLibraryAccess,
  scanEventWindowMediaWithDiagnostics,
  type ScanDiagnostics,
} from './mediaWatcher';
import {
  createActionDeduplicator,
  createNotificationDispatcher,
  type NotificationPayload,
} from './notificationThrottle';
import type { GuestSession } from '../types';

// Version bumped to v6 so Android registers a MIN-importance silent channel
// (no heads-up popups, no status-bar flicker, no sound/vibration) while keeping
// the single persistent Pause/Resume toggle accessible in the shade.
const CHANNEL_ID = 'eventsync-live-toggle-v6';
const CATEGORY_ON = 'EVENTSYNC_ON';
const CATEGORY_PAUSED = 'EVENTSYNC_PAUSED';
const NOTIFICATION_ID = 'eventsync-live-notification';
const ACTIVE_SESSION_KEY = 'eventsync.active_guest_session.v1';
const BG_NOTIFICATION_TASK = 'EVENTSYNC_BG_NOTIFICATION_ACTION';
const SAFETY_POLL_MS = 10_000;

export const ACTION_PAUSE_SYNC = 'eventsync_pause';
export const ACTION_RESUME_SYNC = 'eventsync_resume';
export const ACTION_STOP_SYNC = 'eventsync_stop';

let categoriesReady = false;
let taskRegistered = false;

// UI-independent singleton watcher state so background Resume immediately restores
// MediaStore & sync listeners without opening Event Manager.
let activeSession: GuestSession | null = null;
let mediaLibSub: { remove(): void } | null = null;
let appStateSub: { remove(): void } | null = null;
let syncIntervalId: ReturnType<typeof setInterval> | null = null;
const probeSession = createSessionProbe(eventSyncApi.getMe);
let syncCycleInFlight = false;
let lastScanDiag: ScanDiagnostics | null = null;
let lastScanError: string | null = null;

type WatcherStatusListener = (diag: ScanDiagnostics | null, error: string | null) => void;
const watcherListeners = new Set<WatcherStatusListener>();

const actionDedup = createActionDeduplicator({ windowMs: 800 });

try {
  // Never pop heads-up alerts/banners when updating the persistent status notification in-app
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: false,
      shouldPlaySound: false,
      shouldSetBadge: false,
      shouldShowBanner: false,
      shouldShowList: true,
    }),
  });
} catch {
  // Safe fallback
}

async function ensureCategories() {
  if (categoriesReady) return;
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'EventSync Live Sync Controls',
      importance: Notifications.AndroidImportance.MIN,
      sound: null,
      enableVibrate: false,
      enableLights: false,
      showBadge: false,
    });
  }
  await Notifications.setNotificationCategoryAsync(CATEGORY_ON, [
    { identifier: ACTION_PAUSE_SYNC, buttonTitle: 'Pause Sync', options: { opensAppToForeground: false } },
    { identifier: ACTION_STOP_SYNC, buttonTitle: 'Stop', options: { opensAppToForeground: false } },
  ]);
  await Notifications.setNotificationCategoryAsync(CATEGORY_PAUSED, [
    { identifier: ACTION_RESUME_SYNC, buttonTitle: 'Resume Sync', options: { opensAppToForeground: false } },
    { identifier: ACTION_STOP_SYNC, buttonTitle: 'Stop', options: { opensAppToForeground: false } },
  ]);
  categoriesReady = true;
}

const notificationDispatcher = createNotificationDispatcher({
  minIntervalMs: 3000,
  send: async (payload: NotificationPayload) => {
    await ensureCategories();
    await Notifications.scheduleNotificationAsync({
      identifier: NOTIFICATION_ID,
      content: {
        title: payload.syncPaused
          ? `EventSync PAUSED • ${payload.eventTitle}`
          : `EventSync ON • ${payload.eventTitle}`,
        body: payload.syncPaused
          ? 'Private mode: photos taken in your device camera will NOT upload.'
          : 'Auto-syncing device camera photos silently.',
        categoryIdentifier: payload.syncPaused ? CATEGORY_PAUSED : CATEGORY_ON,
        sticky: true,
        autoDismiss: false,
        sound: false,
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
      trigger: null,
    });
  },
});

function emitWatcherStatus() {
  for (const listener of watcherListeners) {
    try {
      listener(lastScanDiag, lastScanError);
    } catch {
      // ignore UI subscriber errors
    }
  }
}

export function subscribeToSyncWatcherStatus(listener: WatcherStatusListener): () => void {
  watcherListeners.add(listener);
  listener(lastScanDiag, lastScanError);
  return () => {
    watcherListeners.delete(listener);
  };
}

async function loadActiveSession(): Promise<GuestSession | null> {
  if (activeSession) return activeSession;
  const raw = await AsyncStorage.getItem(ACTIVE_SESSION_KEY);
  if (!raw) return null;
  try {
    activeSession = JSON.parse(raw) as GuestSession;
    return activeSession;
  } catch {
    return null;
  }
}

export async function updateActiveSyncSession(session: GuestSession): Promise<void> {
  if (mobileSyncEngine.isEventHalted(session.event.id)) return;
  activeSession = session;
  await AsyncStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(session));
  const phase = session.event.upload_phase || 'open';
  if (phase === 'closed' || phase === 'archived') {
    pauseMediaWatchers();
  }
}

export async function displayForegroundNotification(
  payload: NotificationPayload,
  options?: { force?: boolean }
) {
  try {
    await notificationDispatcher.dispatch(payload, options);
  } catch (err) {
    console.warn('[EventSync Notification]', err);
  }
}

function pauseMediaWatchers() {
  if (mediaLibSub) {
    mediaLibSub.remove();
    mediaLibSub = null;
  }
  if (syncIntervalId) {
    clearInterval(syncIntervalId);
    syncIntervalId = null;
  }
}

function detachAllWatchers() {
  pauseMediaWatchers();
  if (appStateSub) {
    appStateSub.remove();
    appStateSub = null;
  }
  activeSession = null;
  lastScanDiag = null;
  lastScanError = null;
}

/**
 * Runs one coalesced camera-roll scan + upload queue cycle for the active guest session.
 * Safe to invoke from MediaLibrary.addListener, AppState, notification Resume, or manual Sync Roll.
 */
export async function runBackgroundSyncCycle(
  overrideSession?: GuestSession | null, foreground = false
): Promise<ScanDiagnostics | null> {
  if (syncCycleInFlight) return lastScanDiag;
  syncCycleInFlight = true;
  try {
    await mobileSyncEngine.ensureInitialized();
    const original = overrideSession || (await loadActiveSession());
    if (!original || mobileSyncEngine.isEventHalted(original.event.id)) {
      return null;
    }

    let session: GuestSession = original;
    const isCurrent = () => activeSession === original && !mobileSyncEngine.isEventHalted(original.event.id);
    try {
      const refreshed = await probeSession(original, foreground, isCurrent);
      if (!refreshed || !isCurrent()) return null;
      if (refreshed !== original) {
        session = refreshed;
        await updateActiveSyncSession(session);
        if (activeSession !== session || mobileSyncEngine.isEventHalted(session.event.id)) return null;
      }
    } catch (error: any) {
      if (isCurrent() && SESSION_REVOKED_CODES.has(error?.code)) {
        await mobileSyncEngine.haltEvent(original.event.id);
        await notifySessionRevoked(original.event.id, error.code, error.message);
      }
      return null;
    }
    const settings = mobileSyncEngine.getSettings();
    const phase = session.event.upload_phase || 'open';
    const isClosed = phase === 'closed' || phase === 'archived';
    const isMuted = Boolean(session.member?.uploads_muted);

    if (isClosed) {
      pauseMediaWatchers();
      return lastScanDiag;
    }

    if (settings.syncPaused || isMuted) {
      return lastScanDiag;
    }

    if (settings.autoWatchCameraRoll && (phase === 'open' || phase === 'flush')) {
      try {
        const diag = await scanEventWindowMediaWithDiagnostics(
          session.event,
          session.member?.capture_floor_at,
          true
        );
        lastScanDiag = diag;
        lastScanError = diag.errors.length ? diag.errors.length + ' scan errors. First: ' + diag.errors[0] : null;
      } catch (err: any) {
        lastScanError = err?.message || 'Camera roll scan failed';
      }
      emitWatcherStatus();
    }

    // Uploads run completely silently — do NOT dispatch or re-post OS notifications per upload.
    await mobileSyncEngine.processQueue({ token: session.token, eventId: session.event.id });

    return lastScanDiag;
  } finally {
    syncCycleInFlight = false;
  }
}

/**
 * Arms MediaLibrary listener, AppState listener, and periodic safety-net sync loop
 * independent of any mounted React screen.
 */
export async function ensureBackgroundSyncWatchersActive(session: GuestSession): Promise<void> {
  activeSession = session;
  await AsyncStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(session));

  const phase = session.event.upload_phase || 'open';
  const isClosed = phase === 'closed' || phase === 'archived';
  const isPaused = mobileSyncEngine.getSettings().syncPaused;

  if (!appStateSub) {
    appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && activeSession && !mobileSyncEngine.getSettings().syncPaused) {
        runBackgroundSyncCycle(activeSession, true).catch(() => {});
      }
    });
  }

  if (isClosed || isPaused) {
    pauseMediaWatchers();
    return;
  }

  const perm = await requestMediaLibraryAccess().catch(() => ({ granted: false, accessPrivileges: 'none' }));
  if (!perm.granted) {
    lastScanError = 'Photo library permission needed to auto-sync device camera photos.';
    emitWatcherStatus();
    return;
  }

  if (!mediaLibSub) {
    mediaLibSub = MediaLibrary.addListener(() => {
      runBackgroundSyncCycle().catch(() => {});
    });
  }

  if (!syncIntervalId) {
    syncIntervalId = setInterval(() => {
      runBackgroundSyncCycle().catch(() => {});
    }, SAFETY_POLL_MS);
  }
}

export async function handleNotificationAction(actionId?: string, responseKey?: string | null) {
  if (!actionId || actionId === Notifications.DEFAULT_ACTION_IDENTIFIER) return;
  if (!actionDedup.shouldProcess(actionId, responseKey)) return;

  await mobileSyncEngine.ensureInitialized();
  const session = await loadActiveSession();

  if (actionId === ACTION_PAUSE_SYNC) {
    if (!session || mobileSyncEngine.isEventHalted(session.event.id)) return;
    await mobileSyncEngine.setSyncPaused(true, session.event.id);
    pauseMediaWatchers();
    await displayForegroundNotification(
      {
        eventTitle: session.event.title,
        syncPaused: true,
      },
      { force: true }
    );
  } else if (actionId === ACTION_RESUME_SYNC) {
    if (!session || mobileSyncEngine.isEventHalted(session.event.id)) return;
    await mobileSyncEngine.setSyncPaused(false, session.event.id);
    // Immediately re-arm MediaLibrary & background sync watchers without requiring UI open
    await ensureBackgroundSyncWatchersActive(session);
    await displayForegroundNotification(
      {
        eventTitle: session.event.title,
        syncPaused: false,
      },
      { force: true }
    );
    await runBackgroundSyncCycle(session).catch(() => {});
  } else if (actionId === ACTION_STOP_SYNC) {
    await stopForegroundSync();
  }
}

/**
 * Registers the official Expo background notification task at module root (App.tsx)
 * so tapping Pause Sync / Resume Sync in the shade works even when EventSync is backgrounded.
 */
export function registerForegroundSyncHeadlessHandlers() {
  if (taskRegistered) return;
  taskRegistered = true;
  try {
    if (!TaskManager.isTaskDefined(BG_NOTIFICATION_TASK)) {
      TaskManager.defineTask(BG_NOTIFICATION_TASK, async ({ data, error }) => {
        if (error || !data) return;
        const payload = data as {
          actionIdentifier?: string;
          notification?: { date?: number; request?: { identifier?: string } };
          response?: {
            actionIdentifier?: string;
            notification?: { date?: number; request?: { identifier?: string } };
          };
        };
        const actionId = payload.actionIdentifier || payload.response?.actionIdentifier;
        const notif = payload.notification || payload.response?.notification;
        const responseKey = notif ? `${notif.request?.identifier || ''}:${notif.date || ''}` : null;
        await handleNotificationAction(actionId, responseKey);
      });
    }
    Notifications.registerTaskAsync(BG_NOTIFICATION_TASK).catch(() => {});
  } catch (err) {
    console.warn('[EventSync] BG notification task skipped:', err);
  }
}

export function attachForegroundNotificationListener() {
  try {
    Notifications.getLastNotificationResponseAsync()
      .then((res) => {
        if (res?.actionIdentifier) {
          const responseKey = `${res.notification.request.identifier}:${res.notification.date}`;
          handleNotificationAction(res.actionIdentifier, responseKey).catch(() => {});
        }
      })
      .catch(() => {});

    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const responseKey = `${response.notification.request.identifier}:${response.notification.date}`;
      handleNotificationAction(response.actionIdentifier, responseKey).catch(() => {});
    });
    return () => sub.remove();
  } catch {
    return () => {};
  }
}

/**
 * Restores background sync watchers at app boot if an active guest session is persisted,
 * so the guest never needs to manually open Event Manager to resume capture watching.
 */
export async function restoreForegroundSyncIfActive(): Promise<void> {
  try {
    await mobileSyncEngine.ensureInitialized();
    const session = await loadActiveSession();
    if (!session || mobileSyncEngine.isEventHalted(session.event.id)) return;
    await ensureBackgroundSyncWatchersActive(session);
    if (!mobileSyncEngine.getSettings().syncPaused) {
      runBackgroundSyncCycle(session, true).catch(() => {});
    }
  } catch {
    // non-fatal boot recovery
  }
}

export async function startForegroundSync(session: GuestSession): Promise<boolean> {
  try {
    await mobileSyncEngine.ensureInitialized();
    activeSession = session;
    await AsyncStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(session));

    const { status: existing } = await Notifications.getPermissionsAsync();
    let finalStatus = existing;
    if (existing !== 'granted') {
      const req = await Notifications.requestPermissionsAsync();
      finalStatus = req.status;
    }

    await ensureBackgroundSyncWatchersActive(session);

    if (finalStatus !== 'granted') {
      runBackgroundSyncCycle(session).catch(() => {});
      return false;
    }

    await displayForegroundNotification(
      {
        eventTitle: session.event.title,
        syncPaused: mobileSyncEngine.getSettings().syncPaused,
      },
      { force: true }
    );

    if (!mobileSyncEngine.getSettings().syncPaused) {
      runBackgroundSyncCycle(session).catch(() => {});
    }

    return true;
  } catch (err) {
    console.warn('[EventSync Start]', err);
    return false;
  }
}

export async function toggleSyncPausedForSession(
  session: GuestSession,
  paused: boolean
): Promise<boolean> {
  await mobileSyncEngine.ensureInitialized();
  const updated = await mobileSyncEngine.setSyncPaused(paused, session.event.id);
  if (updated.syncPaused) {
    pauseMediaWatchers();
  } else {
    await ensureBackgroundSyncWatchersActive(session);
  }
  await displayForegroundNotification(
    {
      eventTitle: session.event.title,
      syncPaused: updated.syncPaused,
    },
    { force: true }
  );
  if (!updated.syncPaused) {
    runBackgroundSyncCycle(session).catch(() => {});
  }
  return updated.syncPaused;
}

export async function stopForegroundSync(): Promise<void> {
  detachAllWatchers();
  notificationDispatcher.reset();
  actionDedup.reset();
  await AsyncStorage.removeItem(ACTIVE_SESSION_KEY);
  try {
    await Notifications.dismissNotificationAsync(NOTIFICATION_ID);
  } catch {
    // ignore
  }
}
