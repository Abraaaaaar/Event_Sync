import crypto from 'node:crypto';

/**
 * Production Supabase PostgreSQL repository using PostgREST over Node 18 native fetch.
 * Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in environment.
 */
export function createSupabaseRepository({ url, serviceRoleKey }) {
  if (!url || !serviceRoleKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required when DATABASE_MODE=supabase');
  }

  const baseHeaders = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    'Content-Type': 'application/json',
    Prefer: 'return=representation',
  };

  async function request(tablePath, { method = 'GET', body } = {}) {
    const res = await fetch(`${url}/rest/v1/${tablePath}`, {
      method,
      headers: baseHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Supabase request failed (${res.status}): ${text}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  return {
    async upsertHost({ email, displayName }) {
      const normalized = String(email).trim().toLowerCase();
      const existing = await request(`hosts?email=eq.${encodeURIComponent(normalized)}&limit=1`);
      if (existing && existing.length > 0) return existing[0];
      const [created] = await request('hosts', {
        method: 'POST',
        body: {
          id: crypto.randomUUID(),
          email: normalized,
          display_name: displayName || normalized.split('@')[0],
          plan_tier: 'free',
        },
      });
      return created;
    },

    async createEvent(eventData) {
      const [created] = await request('events', {
        method: 'POST',
        body: { id: crypto.randomUUID(), ...eventData },
      });
      return created;
    },

    async getEventById(id) {
      const rows = await request(`events?id=eq.${encodeURIComponent(id)}&limit=1`);
      return rows?.[0] || null;
    },

    async getEventByInviteCode(code) {
      const normalized = String(code || '').trim().toUpperCase();
      const rows = await request(`events?invite_code=eq.${encodeURIComponent(normalized)}&limit=1`);
      return rows?.[0] || null;
    },

    async addParticipant({ eventId, displayName, deviceFingerprint }) {
      const [created] = await request('event_participants', {
        method: 'POST',
        body: {
          id: crypto.randomUUID(),
          event_id: eventId,
          display_name: displayName || 'Guest',
          device_fingerprint: deviceFingerprint || null,
          role: 'guest',
        },
      });
      return created;
    },

    async getParticipantById(id) {
      const rows = await request(`event_participants?id=eq.${encodeURIComponent(id)}&limit=1`);
      return rows?.[0] || null;
    },

    async findMediaByHash(eventId, sha256Hash) {
      const rows = await request(
        `media_assets?event_id=eq.${encodeURIComponent(eventId)}&sha256_hash=eq.${encodeURIComponent(
          sha256Hash
        )}&moderation_status=neq.deleted&limit=1`
      );
      return rows?.[0] || null;
    },

    async createMediaAsset(assetData) {
      const [created] = await request('media_assets', {
        method: 'POST',
        body: { id: assetData.id || crypto.randomUUID(), ...assetData },
      });
      return created;
    },

    async getMediaAssetById(id) {
      const rows = await request(`media_assets?id=eq.${encodeURIComponent(id)}&limit=1`);
      return rows?.[0] || null;
    },

    async confirmMediaAsset(mediaId, metadata = {}) {
      const existing = await this.getMediaAssetById(mediaId);
      if (!existing) return null;

      const [updated] = await request(`media_assets?id=eq.${encodeURIComponent(mediaId)}`, {
        method: 'PATCH',
        body: {
          upload_status: 'completed',
          confirmed_at: new Date().toISOString(),
          ...(metadata.width ? { width: metadata.width } : {}),
          ...(metadata.height ? { height: metadata.height } : {}),
          ...(metadata.durationMs ? { duration_ms: metadata.durationMs } : {}),
          ...(metadata.thumbnailKey ? { thumbnail_key: metadata.thumbnailKey } : {}),
        },
      });

      if (existing.upload_status !== 'completed') {
        const event = await this.getEventById(existing.event_id);
        if (event) {
          await request(`events?id=eq.${encodeURIComponent(event.id)}`, {
            method: 'PATCH',
            body: {
              used_storage_bytes: Number(event.used_storage_bytes || 0) + Number(existing.size_bytes || 0),
              updated_at: new Date().toISOString(),
            },
          });
        }
      }
      return updated;
    },

    async listEventMedia(eventId) {
      return request(
        `media_assets?event_id=eq.${encodeURIComponent(
          eventId
        )}&upload_status=eq.completed&moderation_status=neq.deleted&order=captured_at.desc`
      );
    },

    async deleteMediaAsset(eventId, mediaId) {
      const [updated] = await request(
        `media_assets?id=eq.${encodeURIComponent(mediaId)}&event_id=eq.${encodeURIComponent(eventId)}`,
        {
          method: 'PATCH',
          body: { moderation_status: 'deleted', upload_status: 'deleted' },
        }
      );
      return updated || null;
    },
  };
}
