import * as MediaLibrary from 'expo-media-library/legacy';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import { cameraCandidate, cameraPages } from './cameraPolicy';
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
  skippedUnsupported: number;
  errors: string[];
  newestAssetTime: string | null;
  permissionAccess: string;
}

type SessionRevokedHandler = (eventId: string, code: string, message?: string) => Promise<void> | void;
let sessionRevokedListener: SessionRevokedHandler | null = null;

export async function notifySessionRevoked(eventId: string, code: string, message?: string) {
  await sessionRevokedListener?.(eventId, code, message);
}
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
  const dest = cachePath(assetId, ext);
  const partial = dest + '.' + Crypto.randomUUID() + '.part';
  try {
    try {
      await FileSystem.copyAsync({ from: preferredUri, to: partial });
    } catch (error) {
      if (!fallbackUri || fallbackUri === preferredUri) throw error;
      await deleteTempCacheFile(partial);
      await FileSystem.copyAsync({ from: fallbackUri, to: partial });
    }
    const copy = await FileSystem.getInfoAsync(partial);
    const original = await FileSystem.getInfoAsync(preferredUri).catch(() => null);
    if (!copy.exists || !copy.size || (original?.exists && original.size && original.size !== copy.size)) {
      throw new Error('Incomplete file copy');
    }
    await deleteTempCacheFile(dest);
    await FileSystem.moveAsync({ from: partial, to: dest });
    return dest;
  } finally {
    await deleteTempCacheFile(partial);
  }
}

function cachePath(assetId: string, ext: string) {
  if (!FileSystem.cacheDirectory) throw new Error('No temporary storage available');
  return FileSystem.cacheDirectory + 'eventsync_' + String(assetId).replace(/[^a-zA-Z0-9_-]/g, '_') + '.' + ext;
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
  throw new Error('Cannot verify original. Please retry the scan.');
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
  verifySource: async (item) => {
    if (item.cameraAssetId && item.sourceModifiedAt) {
      const live = await MediaLibrary.getAssetInfoAsync(item.cameraAssetId);
      if (live.modificationTime !== item.sourceModifiedAt) {
        throw new Error('Original was edited. Skipped the earlier copy.');
      }
    }
    if (await hashLocalFile(item.localUri) !== item.sha256Hash) {
      await deleteTempCacheFile(item.localUri);
      throw new Error('Temporary file changed. Run Sync Roll to restore the original.');
    }
  },
  hashFile: hashLocalFile,
  requestPresign: (token, payload) => eventSyncApi.requestPresignedUpload(token, payload),
  uploadBinary: uploadFileToPresignedUrl,
  confirmUpload: (token, payload) => eventSyncApi.confirmUpload(token, payload),
  onUploadConfirmed: async (item) => {
    await deleteTempCacheFile(item.localUri);
  },
  onSessionRevoked: notifySessionRevoked,
  getNetworkState: async () => {
    const state = await Network.getNetworkStateAsync();
    return {
      isConnected: Boolean(state.isConnected && state.isInternetReachable !== false),
      isWifi: state.type === Network.NetworkStateType.WIFI,
    };
  },
});

export async function requestMediaLibraryAccess(): Promise<{ granted: boolean; accessPrivileges: string }> {
  const existing = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
  if (existing.granted) {
    return { granted: true, accessPrivileges: String(existing.accessPrivileges || 'all') };
  }
  const req = await MediaLibrary.requestPermissionsAsync(false, ['photo', 'video']);
  return { granted: Boolean(req.granted), accessPrivileges: String(req.accessPrivileges || 'none') };
}

const scans = new Map<string, Promise<ScanDiagnostics>>();

export function scanEventWindowMediaWithDiagnostics(event: EventRecord, captureFloorAt?: string | null, automatic = false) {
  const existing = scans.get(event.id);
  if (existing) return existing;
  const scan = scanCamera(event, captureFloorAt, automatic).finally(() => scans.delete(event.id));
  scans.set(event.id, scan);
  return scan;
}

async function scanCamera(event: EventRecord, captureFloorAt: string | null | undefined, automatic: boolean): Promise<ScanDiagnostics> {
  await mobileSyncEngine.ensureInitialized();
  if (mobileSyncEngine.isEventHalted(event.id)) {
    return {
      scanned: 0,
      inWindow: 0,
      added: 0,
      skippedPaused: 0,
      skippedDuplicate: 0, skippedUnsupported: 0,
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
  const maxMs = Date.parse(effEndIso);
  const album = await MediaLibrary.getAlbumAsync('Camera');
  if (!album) throw new Error('Camera album unavailable. Check photo permissions. Other albums are skipped.');
  const diag: ScanDiagnostics = {
    scanned: 0, inWindow: 0, added: 0, skippedPaused: 0, skippedDuplicate: 0, skippedUnsupported: 0,
    errors: [], newestAssetTime: null, permissionAccess: perm.accessPrivileges,
  };
  const stopped = () => mobileSyncEngine.isEventHalted(event.id) || mobileSyncEngine.getSettings().syncPaused ||
    (automatic && !mobileSyncEngine.getSettings().autoWatchCameraRoll);
  const previous = new Map(mobileSyncEngine.getQueue(event.id).map(q => [q.localUri, q]));
  const pages = cameraPages((after?: string) => MediaLibrary.getAssetsAsync({
    album, first: 60, after, createdAfter: minMs - 1, createdBefore: maxMs + 1,
    mediaType: ['photo', 'video'], sortBy: [['creationTime', false]],
  }));
  for await (const assets of pages) {
    for (const asset of assets as MediaLibrary.Asset[]) {
      if (stopped()) return diag;
      diag.scanned++;
      const candidate = cameraCandidate(asset, minMs, maxMs);
      if (!candidate) {
        diag.skippedUnsupported++;
        continue;
      }
      const { ms, ext, mime } = candidate;
      if (!diag.newestAssetTime) diag.newestAssetTime = new Date(ms).toLocaleString();
      diag.inWindow++;
      try {
        const path = cachePath(asset.id, ext);
        const prior = previous.get(path);
        if (prior && prior.status !== 'cancelled') {
          if (!['queued', 'waiting_wifi', 'failed'].includes(prior.status)) {
            diag.skippedDuplicate++;
            continue;
          }
          const file = await FileSystem.getInfoAsync(path);
          if (file.exists && file.size === prior.sizeBytes) {
            diag.skippedDuplicate++;
            continue;
          }
        }
        const info = await MediaLibrary.getAssetInfoAsync(asset);
        const local = info.localUri || asset.uri;
        if (local.startsWith('file:') && !/\/DCIM\/Camera\/[^/]+$/i.test(local)) {
          diag.skippedUnsupported++;
          continue;
        }
        const source = asset.uri.startsWith('content://') ? asset.uri :
          await MediaLibrary.getAssetContentUriAsync(asset).catch(() => local);
        const uri = await ensureReadableCacheUri(source, source === local ? asset.uri : local, asset.id, ext);
        const copy = await FileSystem.getInfoAsync(uri);
        if (!copy.exists || !copy.size) throw new Error('Copy unavailable');
        if (prior && prior.status !== 'cancelled') {
          if (await hashLocalFile(uri) !== prior.sha256Hash) {
            await deleteTempCacheFile(uri);
            throw new Error('Original changed. Skipped replacement.');
          }
          await mobileSyncEngine.retryItem(prior.id);
          continue;
        }
        if (stopped()) {
          await deleteTempCacheFile(uri);
          return diag;
        }
        const result = await mobileSyncEngine.enqueueMedia({
          event, localUri: uri, filename: asset.filename, mimeType: mime, sizeBytes: copy.size,
          capturedAt: new Date(ms).toISOString(), captureFloorAt, cameraAssetId: asset.id, sourceModifiedAt: asset.modificationTime,
        });
        if (result.enqueued) diag.added++;
        else {
          if (result.reason !== 'ALREADY_IN_QUEUE') await deleteTempCacheFile(uri);
          if (result.reason === 'CAPTURED_WHILE_PAUSED') diag.skippedPaused++;
          else diag.skippedDuplicate++;
        }
      } catch (err: any) {
        diag.errors.push(`${asset.filename || asset.id}: ${err?.message || 'unreadable'}`);
      }
    }
  }
  return diag;
}

export async function scanEventWindowMedia(event: EventRecord, captureFloorAt?: string | null): Promise<number> {
  const diag = await scanEventWindowMediaWithDiagnostics(event, captureFloorAt);
  return diag.added;
}
