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
 * Scans the device camera roll strictly inside the active event window and enqueues
 * matching photos/videos into the resilient sync engine (skipping any captured during pause).
 */
export async function scanEventWindowMedia(event: EventRecord): Promise<number> {
  const permission = await MediaLibrary.requestPermissionsAsync(false, ['photo', 'video']);
  if (!permission.granted) {
    throw new Error('Photo library permission is required to auto-watch event media.');
  }

  const createdAfter = Date.parse(event.starts_at);
  const createdBefore = Date.parse(event.ends_at);

  const page = await MediaLibrary.getAssetsAsync({
    first: 50,
    mediaType: [MediaLibrary.MediaType.photo, MediaLibrary.MediaType.video],
    createdAfter,
    createdBefore,
    sortBy: [[MediaLibrary.SortBy.creationTime, false]],
  });

  let added = 0;
  for (const asset of page.assets) {
    const info = await MediaLibrary.getAssetInfoAsync(asset);
    const localUri = info.localUri || asset.uri;
    const fileInfo = await FileSystem.getInfoAsync(localUri);
    const sizeBytes = fileInfo.exists && 'size' in fileInfo ? Number(fileInfo.size || 0) : 0;
    if (sizeBytes <= 0) continue;

    const mimeType = asset.mediaType === 'video' ? 'video/mp4' : 'image/jpeg';
    const result = await mobileSyncEngine.enqueueMedia({
      event,
      localUri,
      filename: asset.filename || `event_${asset.id}.jpg`,
      mimeType,
      sizeBytes,
      capturedAt: new Date(asset.creationTime).toISOString(),
    });
    if (result.enqueued) added++;
  }
  return added;
}
