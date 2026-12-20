import * as MediaLibrary from 'expo-media-library';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import * as Network from 'expo-network';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createSyncEngine } from './syncEngine';
import { eventSyncApi } from './api';
import type { EventRecord } from '../types';

/**
 * Computes a SHA-256 hash of a local file URI using Expo FileSystem + Expo Crypto.
 */
export async function hashLocalFile(localUri: string): Promise<string> {
  const base64 = await FileSystem.readAsStringAsync(localUri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, base64);
}

/**
 * Streams a local file directly to Cloudflare R2 (or local signed endpoint) via HTTP PUT
 * with upload progress callbacks.
 */
export async function uploadFileToPresignedUrl({
  uploadUrl,
  localUri,
  mimeType,
  headers,
  onProgress,
}: {
  uploadUrl: string;
  localUri: string;
  mimeType: string;
  headers: Record<string, string>;
  onProgress: (ratio: number) => void;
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

  const result = await task.uploadAsync();
  if (!result || result.status < 200 || result.status >= 300) {
    throw new Error(`Direct upload failed with status ${result?.status ?? 'unknown'}`);
  }
}

/**
 * Singleton mobile sync engine configured with AsyncStorage, Expo Crypto, and Expo Network.
 */
export const mobileSyncEngine = createSyncEngine({
  storage: AsyncStorage,
  hashFile: hashLocalFile,
  requestPresign: (token, payload) => eventSyncApi.requestPresignedUpload(token, payload),
  uploadBinary: uploadFileToPresignedUrl,
  confirmUpload: (token, payload) => eventSyncApi.confirmUpload(token, payload),
  getNetworkState: async () => {
    const state = await Network.getNetworkStateAsync();
    return {
      isConnected: Boolean(state.isConnected && state.isInternetReachable !== false),
      isWifi: state.type === Network.NetworkStateType.WIFI,
    };
  },
});

/**
 * Normalizes Android/iOS MediaLibrary timestamps (some Android OEMs return seconds instead of ms).
 */
function normalizeTimestampMs(raw?: number): number {
  if (!raw || !Number.isFinite(raw)) return Date.now();
  return raw < 1e12 ? raw * 1000 : raw;
}

export async function requestMediaLibraryAccess(): Promise<boolean> {
  const existing = await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']);
  if (existing.granted) return true;
  const req = await MediaLibrary.requestPermissionsAsync(false, ['photo', 'video']);
  return Boolean(req.granted);
}

/**
 * Scans the device's recent camera roll and filters strictly in JS for the active
 * event window (avoids Android OEM bugs with native createdAfter/createdBefore queries).
 * Any photo captured during a Pause Sync interval is skipped by mobileSyncEngine.
 */
export async function scanEventWindowMedia(event: EventRecord): Promise<number> {
  const granted = await requestMediaLibraryAccess();
  if (!granted) {
    throw new Error('Photo library permission is required to auto-sync normal camera photos.');
  }

  const startMs = Date.parse(event.starts_at);
  const endMs = Date.parse(event.ends_at) + 15 * 60 * 1000;

  const page = await MediaLibrary.getAssetsAsync({
    first: 50,
    mediaType: [MediaLibrary.MediaType.photo, MediaLibrary.MediaType.video],
    sortBy: [[MediaLibrary.SortBy.creationTime, false]],
  });

  let added = 0;
  for (const asset of page.assets) {
    const createdMs = normalizeTimestampMs(asset.creationTime || asset.modificationTime);
    if (createdMs < startMs || createdMs > endMs) {
      continue;
    }

    const info = await MediaLibrary.getAssetInfoAsync(asset);
    const localUri = info.localUri || asset.uri;
    if (!localUri) continue;

    let sizeBytes = 0;
    try {
      const fileInfo = await FileSystem.getInfoAsync(localUri);
      if (fileInfo.exists && 'size' in fileInfo) {
        sizeBytes = Number(fileInfo.size || 0);
      }
    } catch {
      // Fallback for content:// URIs if needed
    }
    if (sizeBytes <= 0) sizeBytes = 1024;

    const mimeType = asset.mediaType === 'video' ? 'video/mp4' : 'image/jpeg';
    const result = await mobileSyncEngine.enqueueMedia({
      event,
      localUri,
      filename: asset.filename || `camera_${asset.id}.${asset.mediaType === 'video' ? 'mp4' : 'jpg'}`,
      mimeType,
      sizeBytes,
      capturedAt: new Date(createdMs).toISOString(),
    });
    if (result.enqueued) added++;
  }
  return added;
}
