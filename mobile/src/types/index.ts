export interface EventRecord {
  id: string;
  host_id?: string;
  title: string;
  description?: string;
  invite_code: string;
  starts_at: string;
  ends_at: string;
  expires_at: string;
  max_storage_bytes: number;
  used_storage_bytes: number;
  status?: string;
}

export interface HostSession {
  token: string;
  host: {
    id: string;
    email: string;
    display_name: string;
  };
}

export interface GuestSession {
  token: string;
  participant: {
    id: string;
    event_id: string;
    display_name: string;
  };
  event: EventRecord;
}

export interface MediaAsset {
  id: string;
  event_id: string;
  participant_id: string;
  contributor_name?: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  sha256_hash: string;
  captured_at: string;
  upload_status: 'presigned' | 'uploading' | 'completed' | 'failed' | 'deleted';
  moderation_status: 'approved' | 'hidden' | 'deleted';
  downloadUrl?: string;
  thumbnailUrl?: string;
}

export interface GuestSyncSettings {
  syncPaused: boolean;
  wifiOnlyLargeVideos: boolean;
  largeVideoThresholdBytes: number;
  autoWatchCameraRoll: boolean;
}

export type QueueStatus =
  | 'queued'
  | 'hashing'
  | 'uploading'
  | 'completed'
  | 'duplicate'
  | 'failed'
  | 'waiting_wifi'
  | 'excluded';

export interface UploadQueueItem {
  id: string;
  eventId: string;
  localUri: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  capturedAt: string;
  sha256Hash?: string;
  mediaId?: string;
  status: QueueStatus;
  progress: number; // 0 to 1
  attempts: number;
  nextRetryAt: number | null;
  lastError?: string | null;
  createdAt: number;
}
