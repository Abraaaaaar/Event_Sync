import type { EventRecord, GuestSyncSettings, UploadQueueItem } from '../types';

export interface StorageAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface NetworkState {
  isConnected: boolean;
  isWifi: boolean;
}

export interface PauseInterval {
  startMs: number;
  endMs: number | null;
}

export interface SyncEngineConfig {
  storage: StorageAdapter;
  hashFile: (localUri: string) => Promise<string>;
  requestPresign: (
    token: string,
    payload: {
      eventId: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      sha256Hash: string;
      capturedAt: string;
    }
  ) => Promise<{ duplicate: boolean; mediaId: string; uploadUrl?: string; headers?: Record<string, string> }>;
  uploadBinary: (params: {
    uploadUrl: string;
    localUri: string;
    mimeType: string;
    headers: Record<string, string>;
    onProgress: (ratio: number) => void;
  }) => Promise<void>;
  confirmUpload: (token: string, payload: { mediaId: string }) => Promise<unknown>;
  getNetworkState: () => Promise<NetworkState>;
  nowFn?: () => number;
  randomFn?: () => number;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  largeVideoThresholdBytes?: number;
}

export interface SyncEngine {
  init(): Promise<UploadQueueItem[]>;
  subscribe(listener: (queue: UploadQueueItem[], settings: GuestSyncSettings) => void): () => void;
  getQueue(): UploadQueueItem[];
  getSettings(): GuestSyncSettings;
  getPauseIntervals(): PauseInterval[];
  setSyncPaused(paused: boolean): Promise<GuestSyncSettings>;
  updateSettings(patch: Partial<GuestSyncSettings>): Promise<GuestSyncSettings>;
  enqueueMedia(input: {
    event: EventRecord;
    localUri: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    capturedAt: string;
  }): Promise<{ enqueued: boolean; reason?: string; item?: UploadQueueItem; sha256Hash?: string }>;
  excludeItem(itemId: string): Promise<boolean>;
  retryItem(itemId: string): Promise<boolean>;
  processQueue(params: { token: string }): Promise<{
    processed: number;
    completed?: number;
    deferredWifi?: number;
    failed?: number;
    skippedReason?: string;
  }>;
}

export function computeBackoffMs(
  attempt: number,
  baseDelayMs?: number,
  maxDelayMs?: number,
  jitterRatio?: number,
  randomFn?: () => number
): number;

export function isWithinEventWindow(capturedAtIso: string, event: EventRecord, graceMinutes?: number): boolean;

export function isCapturedDuringPause(
  capturedAtIso: string,
  pauseIntervals?: PauseInterval[],
  nowMs?: number
): boolean;

export function createSyncEngine(config: SyncEngineConfig): SyncEngine;
