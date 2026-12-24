export type UploadPhase = 'not_started' | 'open' | 'flush' | 'closed' | 'archived';
export type EventStatus = 'scheduled' | 'active' | 'ended' | 'archived';
export type MemberStatus = 'active' | 'left' | 'banned';

export interface EventRecord {
  id: string;
  host_id?: string;
  title: string;
  description?: string;
  invite_code: string;
  starts_at: string;
  ends_at: string;
  effective_end?: string;
  expires_at: string;
  max_storage_bytes: number;
  used_storage_bytes: number;
  status?: EventStatus;
  upload_phase?: UploadPhase;
  allow_guest_view_main_gallery?: boolean;
  allow_guest_withdraw_on_leave?: boolean;
  joins_locked?: boolean;
  upload_flush_minutes?: number;
  upload_flush_deadline?: string | null;
  ended_at?: string | null;
  ended_by?: 'host' | 'schedule' | null;
  end_mode?: 'flush' | 'hard' | null;
  archived_at?: string | null;
  last_exported_at?: string | null;
}

export interface HostSession {
  refreshExpiresAt: number;
  expiresAt: number;
  token: string;
  host: {
    id: string;
    email: string;
    display_name: string;
  };
}

export interface GuestAlbumSummary {
  id: string;
  member_id?: string;
  display_label: string;
  avatar_color?: string;
  member_status?: MemberStatus;
  uploads_muted?: boolean;
  media_count?: number;
  approved_count?: number;
  total_bytes?: number;
  last_upload_at?: string | null;
  last_seen_at?: string | null;
  pending_queue_count?: number;
  cover_thumbnail_url?: string | null;
  is_mine?: boolean;
}

export interface EventMemberRecord {
  id: string;
  event_id: string;
  display_name: string;
  avatar_color?: string;
  status: MemberStatus;
  uploads_muted?: boolean;
  joined_at?: string;
  last_seen_at?: string | null;
  left_at?: string | null;
  banned_at?: string | null;
  ban_reason?: string | null;
  pending_queue_count?: number;
  album_id?: string | null;
  media_count?: number;
  total_bytes?: number;
  capture_floor_at?: string | null;
  rejoined?: boolean;
}

export interface GuestSession {
  token: string;
  member?: EventMemberRecord;
  participant: {
    id: string;
    event_id: string;
    display_name: string;
  };
  guestAlbum?: GuestAlbumSummary | null;
  event: EventRecord;
}

export interface MediaAsset {
  id: string;
  event_id: string;
  member_id?: string;
  participant_id?: string;
  guest_album_id?: string;
  contributor_name?: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  sha256_hash: string;
  captured_at: string;
  upload_status: 'presigned' | 'uploading' | 'completed' | 'failed' | 'deleted' | 'cancelled';
  moderation_status: 'approved' | 'hidden' | 'deleted' | 'withdrawn';
  featured?: boolean;
  featured_at?: string | null;
  downloadUrl?: string;
  thumbnailUrl?: string;
}

export interface EndPreview {
  activeMembers: number;
  membersWithPendingQueue: number;
  reportedPendingItems: number;
  inFlightPresigned: number;
  lastExportedAt: string | null;
  uploadFlushMinutes: number;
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
  | 'excluded'
  | 'rejected'
  | 'cancelled';

export interface UploadQueueItem {
  cameraAssetId?: string;
  sourceModifiedAt?: number;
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
  errorCode?: string | null;
  createdAt: number;
}
