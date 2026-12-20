import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function createEmptyState() {
  return {
    hosts: [],
    events: [],
    participants: [],
    mediaAssets: [],
    uploadLogs: [],
  };
}

/**
 * Local JSON-file-backed (or pure in-memory when dbPath === ':memory:') repository
 * mirroring the Supabase PostgreSQL schema for zero-setup development and tests.
 */
export function createLocalRepository(dbPath = ':memory:') {
  const persistToDisk = dbPath && dbPath !== ':memory:';
  let state = createEmptyState();

  if (persistToDisk && fs.existsSync(dbPath)) {
    try {
      state = { ...createEmptyState(), ...JSON.parse(fs.readFileSync(dbPath, 'utf8')) };
    } catch {
      state = createEmptyState();
    }
  }

  function flush() {
    if (!persistToDisk) return;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.writeFileSync(dbPath, JSON.stringify(state, null, 2), 'utf8');
  }

  return {
    async upsertHost({ email, displayName }) {
      const normalized = String(email).trim().toLowerCase();
      let host = state.hosts.find((h) => h.email === normalized);
      if (!host) {
        host = {
          id: crypto.randomUUID(),
          email: normalized,
          display_name: displayName || normalized.split('@')[0],
          plan_tier: 'free',
          created_at: new Date().toISOString(),
        };
        state.hosts.push(host);
        flush();
      }
      return host;
    },

    async createEvent(eventData) {
      const event = {
        id: crypto.randomUUID(),
        used_storage_bytes: 0,
        status: 'active',
        allow_cellular_default: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...eventData,
      };
      state.events.push(event);
      flush();
      return event;
    },

    async getEventById(id) {
      return state.events.find((e) => e.id === id) || null;
    },

    async getEventByInviteCode(code) {
      const normalized = String(code || '').trim().toUpperCase();
      return state.events.find((e) => e.invite_code.toUpperCase() === normalized) || null;
    },

    async addParticipant({ eventId, displayName, deviceFingerprint }) {
      const participant = {
        id: crypto.randomUUID(),
        event_id: eventId,
        display_name: displayName || 'Guest',
        device_fingerprint: deviceFingerprint || null,
        role: 'guest',
        sync_paused: false,
        wifi_only_video: true,
        joined_at: new Date().toISOString(),
        last_seen_at: new Date().toISOString(),
      };
      state.participants.push(participant);
      flush();
      return participant;
    },

    async getParticipantById(id) {
      return state.participants.find((p) => p.id === id) || null;
    },

    async findMediaByHash(eventId, sha256Hash) {
      return (
        state.mediaAssets.find(
          (m) => m.event_id === eventId && m.sha256_hash === sha256Hash && m.moderation_status !== 'deleted'
        ) || null
      );
    },

    async createMediaAsset(assetData) {
      const asset = {
        id: assetData.id || crypto.randomUUID(),
        upload_status: 'presigned',
        moderation_status: 'approved',
        created_at: new Date().toISOString(),
        confirmed_at: null,
        ...assetData,
      };
      state.mediaAssets.push(asset);
      state.uploadLogs.push({
        id: crypto.randomUUID(),
        media_asset_id: asset.id,
        status: asset.upload_status,
        attempt_count: 1,
        error_message: null,
        recorded_at: new Date().toISOString(),
      });
      flush();
      return asset;
    },

    async getMediaAssetById(id) {
      return state.mediaAssets.find((m) => m.id === id) || null;
    },

    async confirmMediaAsset(mediaId, metadata = {}) {
      const asset = state.mediaAssets.find((m) => m.id === mediaId);
      if (!asset) return null;

      const wasAlreadyCompleted = asset.upload_status === 'completed';
      asset.upload_status = 'completed';
      asset.confirmed_at = new Date().toISOString();
      if (metadata.width) asset.width = metadata.width;
      if (metadata.height) asset.height = metadata.height;
      if (metadata.durationMs) asset.duration_ms = metadata.durationMs;
      if (metadata.thumbnailKey) asset.thumbnail_key = metadata.thumbnailKey;

      if (!wasAlreadyCompleted) {
        const event = state.events.find((e) => e.id === asset.event_id);
        if (event) {
          event.used_storage_bytes = Number(event.used_storage_bytes || 0) + Number(asset.size_bytes || 0);
          event.updated_at = new Date().toISOString();
        }
      }

      state.uploadLogs.push({
        id: crypto.randomUUID(),
        media_asset_id: asset.id,
        status: 'completed',
        attempt_count: 1,
        error_message: null,
        recorded_at: new Date().toISOString(),
      });
      flush();
      return asset;
    },

    async listEventMedia(eventId, { includeDeleted = false } = {}) {
      return state.mediaAssets
        .filter(
          (m) =>
            m.event_id === eventId &&
            m.upload_status === 'completed' &&
            (includeDeleted || m.moderation_status !== 'deleted')
        )
        .map((m) => {
          const participant = state.participants.find((p) => p.id === m.participant_id);
          return {
            ...m,
            contributor_name: participant ? participant.display_name : 'Guest',
          };
        })
        .sort((a, b) => Date.parse(b.captured_at) - Date.parse(a.captured_at));
    },

    async deleteMediaAsset(eventId, mediaId) {
      const asset = state.mediaAssets.find((m) => m.id === mediaId && m.event_id === eventId);
      if (!asset) return null;
      if (asset.moderation_status !== 'deleted') {
        asset.moderation_status = 'deleted';
        asset.upload_status = 'deleted';
        const event = state.events.find((e) => e.id === eventId);
        if (event) {
          event.used_storage_bytes = Math.max(0, Number(event.used_storage_bytes || 0) - Number(asset.size_bytes || 0));
        }
        flush();
      }
      return asset;
    },
  };
}
