import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { mobileSyncEngine, scanEventWindowMedia } from './mediaWatcher';
import type { GuestSession } from '../types';

const CHANNEL_ID = 'eventsync-live-toggle-v4';
const CATEGORY_ON = 'EVENTSYNC_ON';
const CATEGORY_PAUSED = 'EVENTSYNC_PAUSED';
const NOTIFICATION_ID = 'eventsync-live-notification';
const ACTIVE_SESSION_KEY = 'eventsync.active_guest_session.v1';
const BG_NOTIFICATION_TASK = 'EVENTSYNC_BG_NOTIFICATION_ACTION';

export const ACTION_PAUSE_SYNC = 'eventsync_pause';
export const ACTION_RESUME_SYNC = 'eventsync_resume';
export const ACTION_STOP_SYNC = 'eventsync_stop';

let categoriesReady = false;
let taskRegistered = false;

try {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
} catch {
  // Safe fallback
}

async function loadActiveSession(): Promise<GuestSession | null> {
  const raw = await AsyncStorage.getItem(ACTIVE_SESSION_KEY);
  return raw ? (JSON.parse(raw) as GuestSession) : null;
}

export async function handleNotificationAction(actionId?: string) {
  if (!actionId || actionId === Notifications.DEFAULT_ACTION_IDENTIFIER) return;
  await mobileSyncEngine.init();
  const session = await loadActiveSession();

  if (actionId === ACTION_PAUSE_SYNC) {
    if (!session || mobileSyncEngine.isEventHalted(session.event.id)) return;
    await mobileSyncEngine.setSyncPaused(true, session.event.id);
    await displayForegroundNotification({
      eventTitle: session.event.title,
      syncPaused: true,
      pendingCount: mobileSyncEngine
        .getQueue(session.event.id)
        .filter((q) => ['queued', 'uploading', 'waiting_wifi'].includes(q.status)).length,
    });
  } else if (actionId === ACTION_RESUME_SYNC) {
    if (!session || mobileSyncEngine.isEventHalted(session.event.id)) return;
    await mobileSyncEngine.setSyncPaused(false, session.event.id);
    await scanEventWindowMedia(session.event, session.member?.capture_floor_at).catch(() => {});
    await mobileSyncEngine.processQueue({ token: session.token, eventId: session.event.id }).catch(() => {});
    await displayForegroundNotification({
      eventTitle: session.event.title,
      syncPaused: false,
      pendingCount: mobileSyncEngine
        .getQueue(session.event.id)
        .filter((q) => ['queued', 'uploading', 'waiting_wifi'].includes(q.status)).length,
    });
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
        const payload = data as { actionIdentifier?: string };
        await handleNotificationAction(payload.actionIdentifier);
      });
    }
    Notifications.registerTaskAsync(BG_NOTIFICATION_TASK).catch(() => {});
  } catch (err) {
    console.warn('[EventSync] BG notification task skipped:', err);
  }
}

export function attachForegroundNotificationListener() {
  try {
    // Also process any action tap that happened right before returning to the app
    Notifications.getLastNotificationResponseAsync()
      .then((res) => {
        if (res?.actionIdentifier) {
          handleNotificationAction(res.actionIdentifier).catch(() => {});
        }
      })
      .catch(() => {});

    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      handleNotificationAction(response.actionIdentifier).catch(() => {});
    });
    return () => sub.remove();
  } catch {
    return () => {};
  }
}

async function ensureCategories() {
  if (categoriesReady) return;
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'EventSync Live Camera Toggle',
      importance: Notifications.AndroidImportance.HIGH,
      enableVibrate: false,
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

export async function displayForegroundNotification({
  eventTitle,
  syncPaused,
  pendingCount = 0,
}: {
  eventTitle: string;
  syncPaused: boolean;
  pendingCount?: number;
}) {
  try {
    await ensureCategories();
    await Notifications.scheduleNotificationAsync({
      identifier: NOTIFICATION_ID,
      content: {
        title: syncPaused ? `EventSync PAUSED • ${eventTitle}` : `EventSync ON • ${eventTitle}`,
        body: syncPaused
          ? 'Private mode: photos taken in your camera now will NOT upload.'
          : `Normal camera photos auto-sync${pendingCount > 0 ? ` (${pendingCount} queued)` : ''}.`,
        categoryIdentifier: syncPaused ? CATEGORY_PAUSED : CATEGORY_ON,
        sticky: true,
        autoDismiss: false,
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
      trigger: null,
    });
  } catch (err) {
    console.warn('[EventSync Notification]', err);
  }
}

export async function startForegroundSync(session: GuestSession): Promise<boolean> {
  try {
    await AsyncStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(session));
    const { status: existing } = await Notifications.getPermissionsAsync();
    let finalStatus = existing;
    if (existing !== 'granted') {
      const req = await Notifications.requestPermissionsAsync();
      finalStatus = req.status;
    }
    if (finalStatus !== 'granted') return false;

    const pending = mobileSyncEngine
      .getQueue()
      .filter((q) => ['queued', 'uploading', 'waiting_wifi'].includes(q.status)).length;

    await displayForegroundNotification({
      eventTitle: session.event.title,
      syncPaused: mobileSyncEngine.getSettings().syncPaused,
      pendingCount: pending,
    });
    return true;
  } catch (err) {
    console.warn('[EventSync Start]', err);
    return false;
  }
}

export async function stopForegroundSync(): Promise<void> {
  await AsyncStorage.removeItem(ACTIVE_SESSION_KEY);
  try {
    await Notifications.dismissNotificationAsync(NOTIFICATION_ID);
  } catch {
    // ignore
  }
}
