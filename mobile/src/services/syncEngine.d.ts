import type { EventRecord, GuestSyncSettings, UploadQueueItem } from '../types';

export interface SyncEngineConfig {
  storage: {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
  };
  verifySource?: (item: UploadQueueItem) => Promise<void>;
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
    registerAbort?: (abortFn: () => Promise<void> | void) => void;
  }) => Promise<void>;
  confirmUpload: (token: string, payload: { mediaId: string }) => Promise<unknown>;
  getNetworkState: () => Promise<{ isConnected: boolean; isWifi: boolean }>;
  onUploadConfirmed?: (item: UploadQueueItem) => Promise<void>;
  onSessionRevoked?: (eventId: string, code: string, message?: string) => Promise<void>;
}

export interface SyncEngine {
  init(): Promise<UploadQueueItem[]>;
  ensureInitialized(): Promise<UploadQueueItem[]>;
  subscribe(listener: (queue: UploadQueueItem[], settings: GuestSyncSettings) => void): () => void;
  getQueue(eventId?: string | null): UploadQueueItem[];
  getSettings(): GuestSyncSettings;
  getPauseIntervals(): Array<{ eventId?: string | null; startMs: number; endMs: number | null }>;
  isEventHalted(eventId: string): boolean;
  unhaltEvent(eventId: string): Promise<void>;
  haltEvent(eventId: string): Promise<void>;
  purgeEventData(eventId: string): Promise<string[]>;
  setSyncPaused(paused: boolean, eventId?: string | null): Promise<GuestSyncSettings>;
  updateSettings(patch: Partial<GuestSyncSettings>): Promise<GuestSyncSettings>;
  enqueueMedia(input: {
    cameraAssetId?: string;
    sourceModifiedAt?: number;
    event: EventRecord;
    localUri: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    capturedAt: string;
    captureFloorAt?: string | null;
  }): Promise<{ enqueued: boolean; reason?: string; item?: UploadQueueItem }>;
  excludeItem(itemId: string): Promise<boolean>;
  retryItem(itemId: string): Promise<boolean>;
  processQueue(params: {
    token: string;
    eventId?: string | null;
  }): Promise<{
    processed: number;
    completed?: number;
    deferredWifi?: number;
    failed?: number;
    rejected?: number;
    skippedReason?: string;
  }>;
}

export declare function createSyncEngine(config: SyncEngineConfig): SyncEngine;
export declare function computeBackoffMs(attempt: number): number;
export declare function isWithinEventWindow(
  capturedAtIso: string,
  event: EventRecord,
  graceMinutes?: number,
  captureFloorIso?: string | null
): boolean;
export declare const SESSION_REVOKED_CODES: Set<string>;
export declare const TERMINAL_ITEM_CODES: Set<string>;
