import type { EventRecord, GuestSession, HostSession, MediaAsset } from '../types';

const DEFAULT_API_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:4000';

async function apiRequest<T>(
  path: string,
  options: { method?: string; token?: string; body?: unknown; baseUrl?: string } = {}
): Promise<T> {
  const baseUrl = (options.baseUrl || DEFAULT_API_URL).replace(/\/$/, '');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload.error || `Request failed (${res.status})`);
  }
  return payload as T;
}

export const eventSyncApi = {
  authenticateHost(email: string, displayName: string): Promise<HostSession> {
    return apiRequest('/auth/host', {
      method: 'POST',
      body: { email, displayName },
    });
  },

  createEvent(
    token: string,
    input: { title: string; description?: string; startsAt: string; endsAt: string; maxStorageBytes?: number }
  ): Promise<{ event: EventRecord; inviteCode: string; qrPayload: string; webFallbackUrl: string }> {
    return apiRequest('/events', {
      method: 'POST',
      token,
      body: input,
    });
  },

  joinEvent(inviteCode: string, displayName: string): Promise<GuestSession> {
    const cleanCode = inviteCode.replace(/^eventsync:\/\/join\//i, '').trim().toUpperCase();
    return apiRequest(`/events/${encodeURIComponent(cleanCode)}/join`, {
      method: 'POST',
      body: { displayName: displayName.trim() || 'Guest' },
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

  listEventMedia(token: string, eventId: string): Promise<{ event: EventRecord; count: number; media: MediaAsset[] }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/media`, {
      method: 'GET',
      token,
    });
  },

  deleteEventMedia(token: string, eventId: string, mediaId: string): Promise<{ deleted: boolean; mediaId: string }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/media/${encodeURIComponent(mediaId)}`, {
      method: 'DELETE',
      token,
    });
  },

  exportEventZip(
    token: string,
    eventId: string
  ): Promise<{ status: string; fileCount: number; zipSizeBytes?: number; downloadUrl?: string }> {
    return apiRequest(`/events/${encodeURIComponent(eventId)}/export`, {
      method: 'POST',
      token,
    });
  },
};
