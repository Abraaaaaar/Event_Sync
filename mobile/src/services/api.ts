import * as SecureStore from 'expo-secure-store';
import { createRenewal, type HostCredentials } from './renewal';
import type {
  EndPreview,
  EventMemberRecord,
  EventRecord,
  GuestAlbumSummary,
  GuestSession,
  HostSession,
  MediaAsset,
  UploadPhase,
} from '../types';

import { Alert } from 'react-native';
let onHostExpired: ((token: string) => void) | undefined;
export function watchHostExpiry(listener: (token: string) => void) {
  onHostExpired = listener;
  return () => { if (onHostExpired === listener) onHostExpired = undefined; };
}

let warnedAboutClock = false;
const DEFAULT_API_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:4000';

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code = 'REQUEST_ERROR') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

const sessions = createRenewal(SecureStore, DEFAULT_API_URL,
  token => requestOnce<HostCredentials>('/auth/host/refresh', { method: 'POST', token }),
  token => requestOnce('/auth/host/logout', { method: 'POST', token }),
  token => onHostExpired?.(token));

async function apiRequest<T>(
  path: string,
  options: { method?: string; token?: string; body?: unknown; baseUrl?: string } = {}
): Promise<T> {
  const handle = options.token;
  if (!handle?.startsWith('hs_')) return requestOnce<T>(path, options);
  const token = await sessions.access(handle);
  try {
    return await requestOnce<T>(path, { ...options, token });
  } catch (err) {
    if (!(err instanceof ApiError) || err.code !== 'HOST_SESSION_EXPIRED') throw err;
    const renewed = await sessions.access(handle, token);
    return requestOnce<T>(path, { ...options, token: renewed });
  }
}

async function requestOnce<T>(
  path: string,
  options: { method?: string; token?: string; body?: unknown; baseUrl?: string } = {}
): Promise<T> {
  const baseUrl = (options.baseUrl || DEFAULT_API_URL).replace(/\/$/, '');
  if ((path.startsWith('/auth/host/') || options.token?.startsWith('hs_')) &&
      !/^https:\/\//i.test(baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(baseUrl)) {
    throw new Error('Host sign-in requires an HTTPS API or local loopback.');
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), path.endsWith('/export') ? 600000 : 90000);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method: options.method || 'GET',
      headers,
      signal: controller.signal,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    const serverTime = Date.parse(res.headers.get('date') || '');
    if (!warnedAboutClock && Math.abs(Date.now() - serverTime) > 120000) {
      warnedAboutClock = true;
      Alert.alert('Check your phone clock', 'Your clock differs from the server by over two minutes. Turn on automatic time before sharing photos.');
    }
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(
        payload.error || `Request failed (${res.status})`,
        res.status,
        payload.code || 'REQUEST_ERROR'
      );
    }
    return payload as T;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Server took too long. Check the event before repeating this action.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export const eventSyncApi = {
  async signInWithGoogle(idToken: string): Promise<HostSession> {
    const pair = await requestOnce<HostCredentials>('/auth/host/google', { method: 'POST', body: { idToken } });
    return sessions.login(pair);
  },
  restoreHost: sessions.restore,
  logoutHost: sessions.logout,

  createEvent(
    token: string,
    input: {
      title: string;
      description?: string;
      startsAt: string;
      endsAt: string;
      maxStorageBytes?: number;
      allowGuestViewMainGallery: boolean;
      uploadFlushMinutes?: number;
      allowGuestWithdrawOnLeave?: boolean;
    }
  ): Promise<{
    event: EventRecord;
    uploadPhase: UploadPhase;
    inviteCode: string;
    qrPayload: string;
    webFallbackUrl: string;
  }> {
    return apiRequest('/events', {
      method: 'POST',
      token,
      body: input,
    });
  },

  joinEvent(inviteCode: string, displayName: string, deviceInstallId: string): Promise<GuestSession> {
    const cleanCode = inviteCode.replace(/^eventsync:\/\/join\//i, '').trim().toUpperCase();
    return apiRequest(`/events/${encodeURIComponent(cleanCode)}/join`, {
      method: 'POST',
      body: { displayName: displayName.trim() || 'Guest', deviceInstallId },
    });
  },

  getMe(token: string): Promise<{
    member: EventMemberRecord;
    guestAlbum: GuestAlbumSummary | null;
    event: EventRecord;
  }> {
    return apiRequest('/me', { method: 'GET', token });
  },

  sendHeartbeat(
    token: string,
    pendingQueueCount: number
  ): Promise<{
    uploadPhase: UploadPhase;
    effectiveEnd: string;
    uploadFlushDeadline: string;
    allowGuestViewMainGallery: boolean;
    allowGuestWithdrawOnLeave: boolean;
    uploadsMuted: boolean;
  }> {
    return apiRequest('/me/heartbeat', {
      method: 'POST',
      token,
      body: { pendingQueueCount },
    });
  },

  getMyAlbum(token: string): Promise<{ guestAlbum: GuestAlbumSummary | null; count: number; media: MediaAsset[] }> {
    return apiRequest('/me/album', { method: 'GET', token });
  },

  leaveEvent(
    token: string,
    eventId: string,
    uploadRetention: 'keep' | 'withdraw' = 'keep'
  ): Promise<{
    cleanupFailedCount?: number;
    memberStatus: string;
    alreadyLeft: boolean;
    cancelledAssetCount: number;
    withdrawnAssetCount: number;
    retainedAssetCount: number;
  }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/leave`, {
      method: 'POST',
      token,
      body: { uploadRetention },
    });
  },

  requestPresignedUpload(
    token: string,
    payload: {
      eventId: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      sha256Hash: string;
      capturedAt: string;
    }
  ): Promise<{
    duplicate: boolean;
    mediaId: string;
    guestAlbumId?: string;
    uploadUrl?: string;
    headers?: Record<string, string>;
  }> {
    return apiRequest('/media/presign', {
      method: 'POST',
      token,
      body: payload,
    });
  },

  confirmUpload(
    token: string,
    payload: { mediaId: string; width?: number; height?: number; durationMs?: number }
  ): Promise<{ asset: MediaAsset; downloadUrl: string }> {
    return apiRequest('/media/confirm', {
      method: 'POST',
      token,
      body: payload,
    });
  },

  // --- Main Gallery (Albums + Highlights) ---
  listEventAlbums(
    token: string,
    eventId: string
  ): Promise<{ event: EventRecord; count: number; albums: GuestAlbumSummary[] }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/albums`, { method: 'GET', token });
  },

  listAlbumMedia(
    token: string,
    eventId: string,
    albumId: string
  ): Promise<{ album: GuestAlbumSummary; count: number; media: MediaAsset[] }> {
    return apiRequest(
      `/events/${encodeURIComponent(eventId)}/albums/${encodeURIComponent(albumId)}/media`,
      { method: 'GET', token }
    );
  },

  listEventHighlights(
    token: string,
    eventId: string
  ): Promise<{ event: EventRecord; count: number; media: MediaAsset[] }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/highlights`, { method: 'GET', token });
  },

  // --- Host Moderation, Settings & Lifecycle ---
  setMediaFeatured(
    token: string,
    eventId: string,
    mediaId: string,
    featured: boolean
  ): Promise<{ asset: MediaAsset; featured: boolean }> {
    return apiRequest(
      `/events/${encodeURIComponent(eventId)}/media/${encodeURIComponent(mediaId)}/feature`,
      { method: featured ? 'PUT' : 'DELETE', token }
    );
  },

  setMediaModeration(
    token: string,
    eventId: string,
    mediaId: string,
    moderationStatus: 'approved' | 'hidden'
  ): Promise<{ asset: MediaAsset }> {
    return apiRequest(
      `/events/${encodeURIComponent(eventId)}/media/${encodeURIComponent(mediaId)}/moderation`,
      { method: 'PATCH', token, body: { moderationStatus } }
    );
  },

  deleteEventMedia(token: string, eventId: string, mediaId: string): Promise<{ deleted: boolean; mediaId: string; cleanupFailedCount?: number }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/media/${encodeURIComponent(mediaId)}`, {
      method: 'DELETE',
      token,
    });
  },

  updateEventSettings(
    token: string,
    eventId: string,
    patch: {
      allowGuestViewMainGallery?: boolean;
      allowGuestWithdrawOnLeave?: boolean;
      joinsLocked?: boolean;
      uploadFlushMinutes?: number;
    }
  ): Promise<{ event: EventRecord }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/settings`, {
      method: 'PATCH',
      token,
      body: patch,
    });
  },

  rotateInviteCode(
    token: string,
    eventId: string
  ): Promise<{ event: EventRecord; inviteCode: string; qrPayload: string; webFallbackUrl: string }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/invite/rotate`, {
      method: 'POST',
      token,
    });
  },

  getEndPreview(token: string, eventId: string): Promise<EndPreview> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/end-preview`, { method: 'GET', token });
  },

  endEvent(
    token: string,
    eventId: string,
    mode: 'flush' | 'hard' = 'flush'
  ): Promise<{ event: EventRecord; uploadPhase: UploadPhase; alreadyEnded: boolean }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/end`, {
      method: 'POST',
      token,
      body: { mode },
    });
  },

  archiveEvent(
    token: string,
    eventId: string
  ): Promise<{ event: EventRecord; alreadyArchived: boolean }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/archive`, {
      method: 'POST',
      token,
    });
  },

  // --- Event Manager: Members ---
  listEventMembers(
    token: string,
    eventId: string,
    status: 'all' | 'active' | 'left' | 'banned' = 'all'
  ): Promise<{ event: EventRecord; count: number; members: EventMemberRecord[] }> {
    return apiRequest(
      `/events/${encodeURIComponent(eventId)}/members?status=${encodeURIComponent(status)}`,
      { method: 'GET', token }
    );
  },

  banMember(
    token: string,
    eventId: string,
    memberId: string,
    options: { mediaAction?: 'keep' | 'hide' | 'delete'; reason?: string } = {}
  ): Promise<{ member: EventMemberRecord; deletedMediaCount: number; cleanupFailedCount?: number }> {
    return apiRequest(
      `/events/${encodeURIComponent(eventId)}/members/${encodeURIComponent(memberId)}/ban`,
      { method: 'POST', token, body: options }
    );
  },

  unbanMember(
    token: string,
    eventId: string,
    memberId: string
  ): Promise<{ member: EventMemberRecord }> {
    return apiRequest(
      `/events/${encodeURIComponent(eventId)}/members/${encodeURIComponent(memberId)}/unban`,
      { method: 'POST', token }
    );
  },

  removeMember(
    token: string,
    eventId: string,
    memberId: string,
    options: { mediaAction?: 'keep' | 'hide' | 'delete' } = {}
  ): Promise<{ member: EventMemberRecord; deletedMediaCount: number; cleanupFailedCount?: number }> {
    return apiRequest(
      `/events/${encodeURIComponent(eventId)}/members/${encodeURIComponent(memberId)}/remove`,
      { method: 'POST', token, body: options }
    );
  },

  muteMemberUploads(
    token: string,
    eventId: string,
    memberId: string,
    uploadsMuted: boolean
  ): Promise<{ member: EventMemberRecord }> {
    return apiRequest(
      `/events/${encodeURIComponent(eventId)}/members/${encodeURIComponent(memberId)}/mute`,
      { method: 'PATCH', token, body: { uploadsMuted } }
    );
  },

  exportEventZip(
    token: string,
    eventId: string,
    options: { scope?: 'all' | 'highlights' | 'album'; albumId?: string } = {}
  ): Promise<{ status: string; scope?: string; fileCount: number; zipSizeBytes?: number; downloadUrl?: string }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/export`, {
      method: 'POST',
      token,
      body: options,
    });
  },

  listEventMedia(token: string, eventId: string): Promise<{ event: EventRecord; count: number; media: MediaAsset[] }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/media`, {
      method: 'GET',
      token,
    });
  },
};
