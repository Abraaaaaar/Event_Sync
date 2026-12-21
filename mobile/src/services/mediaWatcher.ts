import * as MediaLibrary from 'expo-media-library/legacy';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import * as Network from 'expo-network';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createSyncEngine } from './syncEngine';
import { eventSyncApi } from './api';
import type { EventRecord } from '../types';

export interface ScanDiagnostics {
  scanned: number;
  inWindow: number;
  added: number;
  skippedPaused: number;
  skippedDuplicate: number;
  errors: string[];
  newestAssetTime: string | null;
  permissionAccess: string;
}

type SessionRevokedHandler = (eventId: string, code: string, message?: string) => Promise<void> | void;
let sessionRevokedListener: SessionRevokedHandler | null = null;

export function setSessionRevokedHandler(handler: SessionRevokedHandler | null) {
  sessionRevokedListener = handler;
}

/**
 * Deletes a temporary eventsync_* file from FileSystem.cacheDirectory (post-upload & leave cleanup).
 */
export async function deleteTempCacheFile(localUri?: string | null): Promise<void> {
  if (!localUri || !FileSystem.cacheDirectory) return;
  if (!localUri.startsWith(FileSystem.cacheDirectory)) return;
  const filename = localUri.slice(FileSystem.cacheDirectory.length);
  if (!filename.startsWith('eventsync_')) return;
  try {
    await FileSystem.deleteAsync(localUri, { idempotent: true });
  } catch {
    // ignore cleanup errors
  }
}

/**
 * Ensures any Android MediaStore URI (content:// or Scoped-Storage file://)
 * is copied into the app's own readable cache directory so hashing & PUT upload
 * never fail with Scoped Storage EACCES on Android 11-17.
 */
async function ensureReadableCacheUri(
  preferredUri: string,
  fallbackUri: string | undefined,
  assetId: string,
  ext: string
): Promise<string> {
  const safeId = String(assetId).replace(/[^a-zA-Z0-9_-]/g, '_');
  const dest = `${FileSystem.cacheDirectory}eventsync_${safeId}.${ext}`;

  const cached = await FileSystem.getInfoAsync(dest);
  if (cached.exists && 'size' in cached && Number(cached.size || 0) > 0) {
    return dest;
  }

  if (
    preferredUri.startsWith(FileSystem.cacheDirectory || '___') ||
    preferredUri.startsWith(FileSystem.documentDirectory || '___')
  ) {
    return preferredUri;
  }

  try {
    await FileSystem.copyAsync({ from: preferredUri, to: dest });
    return dest;
  } catch (err1) {
    if (fallbackUri && fallbackUri !== preferredUri) {
      await FileSystem.copyAsync({ from: fallbackUri, to: dest });
      return dest;
    }
    throw err1;
  }
}

/**
 * Computes a fast, OOM-safe content hash using native streaming MD5 via expo-file-system/legacy.
 */
export async function hashLocalFile(localUri: string): Promise<string> {
  const info = await FileSystem.getInfoAsync(localUri, { md5: true });
  if (info.exists && 'md5' in info && info.md5) {
    const size = 'size' in info ? Number(info.size || 0) : 0;
    return Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      `${info.md5}:${size}`
    );
  }
  const size = info.exists && 'size' in info ? Number(info.size || 0) : 0;
  return Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `${localUri}:${size}:${Date.now()}`
  );
}

/**
 * Streams a local file directly to Cloudflare R2 (or backend signed endpoint) via HTTP PUT
 * with upload progress and cancelAsync() support for instant Leave Event halting.
 */
export async function uploadFileToPresignedUrl({
  uploadUrl,
  localUri,
  mimeType,
  headers,
  onProgress,
  registerAbort,
}: {
  uploadUrl: string;
  localUri: string;
  mimeType: string;
  headers: Record<string, string>;
  onProgress: (ratio: number) => void;
  registerAbort?: (abortFn: () => Promise<void> | void) => void;
}): Promise<void> {
  const task = FileSystem.createUploadTask(
    uploadUrl,
    localUri,
    {
      httpMethod: 'PUT',
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: {
        'Content-Type': mimeType,
        ...headers,
      },
    },
    (progressData) => {
      if (progressData.totalBytesExpectedToSend > 0) {
        onProgress(progressData.totalBytesSent / progressData.totalBytesExpectedToSend);
      }
    }
  );

  if (registerAbort) {
    registerAbort(() => task.cancelAsync());
  }

  const result = await task.uploadAsync();
  if (!result || result.status < 200 || result.status >= 300) {
    throw new Error(`Direct upload failed with status ${result?.status ?? 'unknown'}`);
  }
}

export const mobileSyncEngine = createSyncEngine({
  storage: AsyncStorage,
  hashFile: hashLocalFile,
  requestPresign: (token, payload) => eventSyncApi.requestPresignedUpload(token, payload),
  uploadBinary: uploadFileToPresignedUrl,
  confirmUpload: (token, payload) => eventSyncApi.confirmUpload(token, payload),
  onUploadConfirmed: async (item) => {
    await deleteTempCacheFile(item.localUri);
  },
  onSessionRevoked: async (eventId, code, message) => {
    if (sessionRevokedListener) {
      await sessionRevokedListener(eventId, code, message);
    }
  },
  getNetworkState: async () => {
    const state = await Network.getNetworkStateAsync();
    return {
      isConnected: Boolean(state.isConnected && state.isInternetReachable !== false),
      isWifi: state.type === Network.NetworkStateType.WIFI,
    };
  },
});

function normalizeTimestampMs(raw?: number): number {
  if (!raw || !Number.isFinite(raw) || raw <= 0) return 0;
  return raw < 1e12 ? raw * 1000 : raw;
}

export async function requestMediaLibraryAccess(): Promise<{ granted: boolean; accessPrivileges: string }> {
  const existing = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
  if (existing.granted) {
    return { granted: true, accessPrivileges: String(existing.accessPrivileges || 'all') };
  }
  const req = await MediaLibrary.requestPermissionsAsync(false, ['photo', 'video']);
  return { granted: Boolean(req.granted), accessPrivileges: String(req.accessPrivileges || 'none') };
}

/**
 * Scans recent camera roll sorted by modificationTime (DATE_MODIFIED DESC).
 * Strictly enforces [max(starts_at, capture_floor_at), effective_end + 120s] WITHOUT clamping timestamps.
 */
export async function scanEventWindowMediaWithDiagnostics(
  event: EventRecord,
  captureFloorAt?: string | null
): Promise<ScanDiagnostics> {
  if (mobileSyncEngine.isEventHalted(event.id)) {
    return {
      scanned: 0,
      inWindow: 0,
      added: 0,
      skippedPaused: 0,
      skippedDuplicate: 0,
      errors: [],
      newestAssetTime: null,
      permissionAccess: 'halted',
    };
  }

  const perm = await requestMediaLibraryAccess();
  if (!perm.granted) {
    throw new Error('Photo library permission denied. Allow "All photos & videos" in Android Settings.');
  }

  const startsMs = Date.parse(event.starts_at);
  const floorMs = captureFloorAt ? Date.parse(captureFloorAt) : 0;
  const minMs = Math.max(startsMs, Number.isNaN(floorMs) ? 0 : floorMs);
  const effEndIso = event.effective_end || event.ended_at || event.ends_at;
  const maxMs = Date.parse(effEndIso) + 120 * 1000;

  const page = await MediaLibrary.getAssetsAsync({
    first: 30,
    mediaType: [MediaLibrary.MediaType?.photo || 'photo', MediaLibrary.MediaType?.video || 'video'] as any,
    sortBy: [[MediaLibrary.SortBy?.modificationTime || 'modificationTime', false]] as any,
  });

  const diag: ScanDiagnostics = {
    scanned: page.assets.length,
    inWindow: 0,
    added: 0,
    skippedPaused: 0,
    skippedDuplicate: 0,
    errors: [],
    newestAssetTime: null,
    permissionAccess: perm.accessPrivileges,
  };

  for (const asset of page.assets) {
    const cMs = normalizeTimestampMs(asset.creationTime);
    const mMs = normalizeTimestampMs(asset.modificationTime);
    const bestMs = Math.max(cMs, mMs);

    if (!diag.newestAssetTime && bestMs > 0) {
      diag.newestAssetTime = new Date(bestMs).toLocaleTimeString();
    }

    if (bestMs < minMs || bestMs > maxMs) {
      continue;
    }
    diag.inWindow++;

    try {
      const info = await MediaLibrary.getAssetInfoAsync(asset);
      const ext = asset.mediaType === 'video' ? 'mp4' : 'jpg';
      const preferred = asset.uri && asset.uri.startsWith('content://') ? asset.uri : (info.localUri || asset.uri);
      const fallback = preferred === asset.uri ? info.localUri : asset.uri;

      const readableUri = await ensureReadableCacheUri(preferred, fallback, asset.id, ext);
      const fileInfo = await FileSystem.getInfoAsync(readableUri);
      const sizeBytes = fileInfo.exists && 'size' in fileInfo ? Number(fileInfo.size || 0) : 0;
      if (sizeBytes <= 0) {
        diag.errors.push(`${asset.filename}: 0 bytes`);
        continue;
      }

      const mimeType = asset.mediaType === 'video' ? 'video/mp4' : 'image/jpeg';

      const result = await mobileSyncEngine.enqueueMedia({
        event,
        localUri: readableUri,
        filename: asset.filename || `camera_${asset.id}.${ext}`,
        mimeType,
        sizeBytes,
        capturedAt: new Date(bestMs).toISOString(),
        captureFloorAt,
      });

      if (result.enqueued) {
        diag.added++;
      } else if (result.reason === 'CAPTURED_WHILE_PAUSED') {
        diag.skippedPaused++;
      } else if (result.reason === 'DUPLICATE_HASH' || result.reason === 'ALREADY_IN_QUEUE') {
        diag.skippedDuplicate++;
      }
    } catch (err: any) {
      diag.errors.push(`${asset.filename || asset.id}: ${err?.message || 'unreadable'}`);
    }
  }

  return diag;
}

export async function scanEventWindowMedia(event: EventRecord, captureFloorAt?: string | null): Promise<number> {
  const diag = await scanEventWindowMediaWithDiagnostics(event, captureFloorAt);
  return diag.added;
}
