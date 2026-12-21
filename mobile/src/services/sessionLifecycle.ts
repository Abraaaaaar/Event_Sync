import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { ApiError, eventSyncApi } from './api';
import { deleteTempCacheFile, mobileSyncEngine } from './mediaWatcher';
import { stopForegroundSync } from './foregroundSyncService';
import type { GuestSession } from '../types';

const DEVICE_INSTALL_ID_KEY = 'eventsync.device_install_id.v1';
const PENDING_LEAVES_KEY = 'eventsync.pending_leaves.v1';

interface PendingLeaveRecord {
  eventId: string;
  token: string;
  uploadRetention: 'keep' | 'withdraw';
  createdAt: number;
}

/**
 * Stable per-install UUID used for idempotent joins and ban enforcement.
 */
export async function getOrCreateDeviceInstallId(): Promise<string> {
  const existing = await AsyncStorage.getItem(DEVICE_INSTALL_ID_KEY);
  if (existing && existing.length >= 8) return existing;
  const fresh =
    typeof Crypto.randomUUID === 'function'
      ? Crypto.randomUUID()
      : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  await AsyncStorage.setItem(DEVICE_INSTALL_ID_KEY, fresh);
  return fresh;
}

async function loadPendingLeaves(): Promise<PendingLeaveRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_LEAVES_KEY);
    return raw ? (JSON.parse(raw) as PendingLeaveRecord[]) : [];
  } catch {
    return [];
  }
}

async function savePendingLeaves(list: PendingLeaveRecord[]): Promise<void> {
  await AsyncStorage.setItem(PENDING_LEAVES_KEY, JSON.stringify(list));
}

/**
 * Retries any offline-queued leave requests on app startup or reconnect.
 */
export async function flushPendingLeaves(): Promise<void> {
  const pending = await loadPendingLeaves();
  if (pending.length === 0) return;

  const remaining: PendingLeaveRecord[] = [];
  for (const item of pending) {
    try {
      await eventSyncApi.leaveEvent(item.token, item.eventId, item.uploadRetention);
    } catch (err: any) {
      // Stop retrying on terminal auth/not-found errors; keep on network/5xx errors
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        continue;
      }
      remaining.push(item);
    }
  }
  await savePendingLeaves(remaining);
}

/**
 * Crash-safe Guest Leave Event flow:
 * 1. Halt sync & abort active upload task immediately
 * 2. Dismiss persistent notification & unregister background watcher session
 * 3. Notify backend (or queue for retry if offline; rollback on WITHDRAW_NOT_ALLOWED)
 * 4. Delete temp cached media files & purge event queue/hash/pause state
 */
export async function executeGuestLeave(
  session: GuestSession,
  uploadRetention: 'keep' | 'withdraw' = 'keep'
): Promise<{ ok: boolean; offlineQueued?: boolean; error?: string }> {
  const eventId = session.event.id;

  // 1. Halt sync & abort in-flight upload
  await mobileSyncEngine.haltEvent(eventId);
  // 2. Stop foreground notification & active session marker
  await stopForegroundSync();

  let offlineQueued = false;
  try {
    await eventSyncApi.leaveEvent(session.token, eventId, uploadRetention);
  } catch (err: any) {
    if (err instanceof ApiError && err.code === 'WITHDRAW_NOT_ALLOWED') {
      // Roll back local halt so guest stays in event cleanly
      await mobileSyncEngine.unhaltEvent(eventId);
      return { ok: false, error: err.message };
    }
    // Network / offline error -> queue leave request for background retry, still complete local leave
    if (!(err instanceof ApiError) || err.status >= 500) {
      const pending = await loadPendingLeaves();
      pending.push({
        eventId,
        token: session.token,
        uploadRetention,
        createdAt: Date.now(),
      });
      await savePendingLeaves(pending);
      offlineQueued = true;
    }
  }

  // 4. Purge queue/hashes/pauses & clean up cached media copies
  const removedUris = await mobileSyncEngine.purgeEventData(eventId);
  await Promise.all(removedUris.map((uri) => deleteTempCacheFile(uri)));

  return { ok: true, offlineQueued };
}

/**
 * Local-only teardown when the server revokes membership (SESSION_REVOKED / MEMBER_BANNED / EVENT_ARCHIVED).
 */
export async function teardownRevokedSession(eventId: string): Promise<void> {
  await mobileSyncEngine.haltEvent(eventId);
  await stopForegroundSync();
  const removedUris = await mobileSyncEngine.purgeEventData(eventId);
  await Promise.all(removedUris.map((uri) => deleteTempCacheFile(uri)));
}
