import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const AVATAR_COLORS = [
  '#2563EB',
  '#7C3AED',
  '#DB2777',
  '#059669',
  '#D97706',
  '#0891B2',
  '#4F46E5',
  '#DC2626',
];

function pickAvatarColor(seed) {
  let hash = 0;
  const str = String(seed || '');
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

function createEmptyState() {
  return {
    hosts: [],
    hostSessions: [],
    events: [],
    members: [],
    guestAlbums: [],
    mediaAssets: [],
    uploadLogs: [],
  };
}

function isCountedAsset(asset) {
  return (
    asset &&
    asset.upload_status === 'completed' &&
    (asset.moderation_status === 'approved' || asset.moderation_status === 'hidden')
  );
}

/**
 * Local JSON-file-backed (or pure in-memory when dbPath === ':memory:') repository
 * mirroring the Supabase PostgreSQL schema (v2: lifecycle, privacy, albums, Event Manager).
 */
export function createLocalRepository(dbPath = ':memory:') {
  const persistToDisk = dbPath && dbPath !== ':memory:';
  let state = createEmptyState();

  if (persistToDisk && fs.existsSync(dbPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
      if (!parsed || !Array.isArray(parsed.events) || !Array.isArray(parsed.hosts)) {
        throw new Error('Unexpected database structure');
      }
      state = {
        ...createEmptyState(),
        ...parsed,
        // Migrate legacy 'participants' key if upgrading an existing local JSON file
        members: parsed.members || parsed.participants || [],
        guestAlbums: parsed.guestAlbums || [],
      };
    } catch (cause) {
      throw new Error('Cannot load event database. Preserve the file and restore a verified backup before restarting.', { cause });
    }
  }

  // Coalesce changes pending during an earlier save. Never let an older snapshot
  // finish after a newer one. Each caller awaits the batch containing its change.
  let writing = Promise.resolve();
  let pending;
  function flush() {
    if (!persistToDisk) return;
    if (!pending) {
      pending = writing.then(async () => {
        pending = undefined;
        const snapshot = JSON.stringify(state);
        await fs.promises.mkdir(path.dirname(dbPath), { recursive: true });
        const temp = dbPath + '.' + crypto.randomUUID() + '.tmp';
        try {
          const file = await fs.promises.open(temp, 'wx');
          try {
            await file.writeFile(snapshot);
            await file.sync();
          } finally {
            await file.close();
          }
          await fs.promises.rename(temp, dbPath);
        } finally {
          await fs.promises.rm(temp, { force: true });
        }
      });
      writing = pending.catch(() => {});
    }
    return pending;
  }

  function recalcAlbumAndEvent(eventId, albumId) {
    const event = state.events.find((e) => e.id === eventId);
    if (event) {
      const eventCounted = state.mediaAssets.filter((m) => m.event_id === eventId && isCountedAsset(m));
      event.used_storage_bytes = eventCounted.reduce((sum, m) => sum + Number(m.size_bytes || 0), 0);
      event.updated_at = new Date().toISOString();
    }
    if (albumId) {
      const album = state.guestAlbums.find((a) => a.id === albumId);
      if (album) {
        const albumCounted = state.mediaAssets
          .filter((m) => m.guest_album_id === albumId && isCountedAsset(m))
          .sort((a, b) => Date.parse(b.captured_at) - Date.parse(a.captured_at));
        album.media_count = albumCounted.length;
        album.total_bytes = albumCounted.reduce((sum, m) => sum + Number(m.size_bytes || 0), 0);
        const approved = albumCounted.filter((m) => m.moderation_status === 'approved');
        album.cover_media_id = approved[0]?.id || albumCounted[0]?.id || null;
        if (albumCounted[0]) {
          album.last_upload_at = albumCounted[0].confirmed_at || albumCounted[0].captured_at;
        }
        album.updated_at = new Date().toISOString();
      }
    }
  }

  function ensureAlbumForMember(member) {
    let album = state.guestAlbums.find((a) => a.member_id === member.id);
    if (!album) {
      const now = new Date().toISOString();
      album = {
        id: crypto.randomUUID(),
        event_id: member.event_id,
        member_id: member.id,
        display_label: member.display_name,
        cover_media_id: null,
        media_count: 0,
        total_bytes: 0,
        last_upload_at: null,
        created_at: now,
        updated_at: now,
      };
      state.guestAlbums.push(album);
    } else if (member.display_name && album.display_label !== member.display_name) {
      album.display_label = member.display_name;
      album.updated_at = new Date().toISOString();
    }
    return album;
  }

  function enrichMedia(m) {
    const member = state.members.find((p) => p.id === (m.member_id || m.participant_id));
    return {
      ...m,
      member_id: m.member_id || m.participant_id,
      contributor_name: member ? member.display_name : 'Guest',
      featured: Boolean(m.featured_at),
    };
  }

  return {
    async addHostSession(row, now) {
      state.hostSessions = state.hostSessions.filter(item => item.refresh_until > now);
      state.hostSessions.push(row);
      await flush();
    },
    async hostAccess(hash, now) {
      return state.hostSessions.find(item => item.access_hash === hash && item.access_until > now);
    },
    async hostRefresh(hash, now) {
      const row = state.hostSessions.find(item => item.refresh_hash === hash && item.refresh_until > now);
      if (row) return { ...row, host: state.hosts.find(host => host.id === row.host_id) };
    },
    async rotateHostSession(hash, fields, now) {
      const row = state.hostSessions.find(item => item.refresh_hash === hash && item.refresh_until > now);
      if (!row) return false;
      Object.assign(row, fields);
      await flush();
      return true;
    },
    async removeHostSession(field, hash) {
      state.hostSessions = state.hostSessions.filter(item => item[field] !== hash);
      await flush();
    },

    async upsertHost({ id, email, displayName }) {
      const normalized = String(email).trim().toLowerCase();
      let host = (id && state.hosts.find(h => h.id === id)) ||
        state.hosts.find(h => h.email === normalized);
      if (!host) {
        host = {
          id: id || crypto.randomUUID(),
          email: normalized,
          display_name: displayName || normalized.split('@')[0],
          plan_tier: 'free',
          created_at: new Date().toISOString(),
        };
        state.hosts.push(host);
        await flush();
      }
      return host;
    },

    async createEvent(eventData) {
      const now = new Date().toISOString();
      const event = {
        id: crypto.randomUUID(),
        used_storage_bytes: 0,
        status: 'active',
        allow_cellular_default: false,
        allow_guest_view_main_gallery: Boolean(eventData.allow_guest_view_main_gallery),
        allow_guest_withdraw_on_leave: Boolean(eventData.allow_guest_withdraw_on_leave),
        joins_locked: false,
        upload_flush_minutes: eventData.upload_flush_minutes != null ? Number(eventData.upload_flush_minutes) : 15,
        confirm_grace_seconds: eventData.confirm_grace_seconds != null ? Number(eventData.confirm_grace_seconds) : 300,
        ended_at: null,
        ended_by: null,
        end_mode: null,
        upload_flush_deadline: null,
        archived_at: null,
        last_exported_at: null,
        created_at: now,
        updated_at: now,
        ...eventData,
      };
      state.events.push(event);
      await flush();
      return event;
    },

    async getEventById(id) {
      return state.events.find((e) => e.id === id) || null;
    },

    async getEventByInviteCode(code) {
      const normalized = String(code || '').trim().toUpperCase();
      return state.events.find((e) => e.invite_code.toUpperCase() === normalized) || null;
    },

    async updateEventSettings(eventId, patch) {
      const event = state.events.find((e) => e.id === eventId);
      if (!event) return null;
      if (typeof patch.allow_guest_view_main_gallery === 'boolean') {
        event.allow_guest_view_main_gallery = patch.allow_guest_view_main_gallery;
      }
      if (typeof patch.allow_guest_withdraw_on_leave === 'boolean') {
        event.allow_guest_withdraw_on_leave = patch.allow_guest_withdraw_on_leave;
      }
      if (typeof patch.joins_locked === 'boolean') {
        event.joins_locked = patch.joins_locked;
      }
      if (patch.upload_flush_minutes != null) {
        event.upload_flush_minutes = Number(patch.upload_flush_minutes);
      }
      if (patch.invite_code) {
        event.invite_code = patch.invite_code;
      }
      if (patch.last_exported_at) {
        event.last_exported_at = patch.last_exported_at;
      }
      event.updated_at = new Date().toISOString();
      await flush();
      return event;
    },

    async endEvent(eventId, { mode = 'flush', endedBy = 'host', now = new Date() } = {}) {
      const event = state.events.find((e) => e.id === eventId);
      if (!event) return null;
      if (event.status === 'ended' || event.status === 'archived') {
        return { event, alreadyEnded: true };
      }
      const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
      const endedIso = new Date(nowMs).toISOString();
      const flushMins = mode === 'hard' ? 0 : Number(event.upload_flush_minutes ?? 15);
      const flushDeadlineIso = new Date(nowMs + flushMins * 60 * 1000).toISOString();

      event.status = 'ended';
      event.ended_at = endedIso;
      event.ended_by = endedBy;
      event.end_mode = mode;
      event.upload_flush_deadline = flushDeadlineIso;
      event.updated_at = endedIso;
      await flush();
      return { event, alreadyEnded: false };
    },

    async archiveEvent(eventId, { now = new Date() } = {}) {
      const event = state.events.find((e) => e.id === eventId);
      if (!event) return null;
      if (event.status === 'archived') {
        return { event, alreadyArchived: true };
      }
      const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
      event.status = 'archived';
      event.archived_at = nowIso;
      event.updated_at = nowIso;
      await flush();
      return { event, alreadyArchived: false };
    },

    async getEndPreview(eventId) {
      const event = state.events.find((e) => e.id === eventId);
      if (!event) return null;
      const activeMembers = state.members.filter((m) => m.event_id === eventId && m.status === 'active');
      const membersWithPending = activeMembers.filter((m) => Number(m.pending_queue_count || 0) > 0);
      const reportedPendingItems = membersWithPending.reduce((sum, m) => sum + Number(m.pending_queue_count || 0), 0);
      const inFlightPresigned = state.mediaAssets.filter(
        (a) => a.event_id === eventId && (a.upload_status === 'presigned' || a.upload_status === 'uploading')
      ).length;
      return {
        activeMembers: activeMembers.length,
        membersWithPendingQueue: membersWithPending.length,
        reportedPendingItems,
        inFlightPresigned,
        lastExportedAt: event.last_exported_at || null,
        uploadFlushMinutes: Number(event.upload_flush_minutes ?? 15),
      };
    },

    async joinEvent({ eventId, displayName, deviceInstallId, now = new Date() }) {
      const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
      const event = state.events.find((e) => e.id === eventId);
      if (!event) {
        throw Object.assign(new Error('Event not found.'), { statusCode: 404, code: 'EVENT_NOT_FOUND' });
      }

      const existing = state.members.find(
        (m) => m.event_id === eventId && m.device_install_id === deviceInstallId
      );

      if (existing) {
        if (existing.status === 'banned') {
          throw Object.assign(new Error("You can't join this event."), {
            statusCode: 403,
            code: 'MEMBER_BANNED',
          });
        }
        if (existing.status === 'active') {
          if (displayName && displayName.trim()) {
            existing.display_name = displayName.trim().slice(0, 60);
          }
          existing.last_seen_at = nowIso;
          const album = ensureAlbumForMember(existing);
          await flush();
          return { member: existing, album, rejoined: false };
        }
        // Rejoining after having left
        if (event.joins_locked) {
          throw Object.assign(new Error('The host has paused new joins for this event.'), {
            statusCode: 403,
            code: 'JOINS_LOCKED',
          });
        }
        existing.status = 'active';
        existing.left_at = null;
        existing.rejoined_at = nowIso;
        existing.capture_floor_at = nowIso;
        existing.session_version = Number(existing.session_version || 1) + 1;
        existing.last_seen_at = nowIso;
        if (displayName && displayName.trim()) {
          existing.display_name = displayName.trim().slice(0, 60);
        }
        const album = ensureAlbumForMember(existing);
        await flush();
        return { member: existing, album, rejoined: true };
      }

      if (event.joins_locked) {
        throw Object.assign(new Error('The host has paused new joins for this event.'), {
          statusCode: 403,
          code: 'JOINS_LOCKED',
        });
      }

      const memberId = crypto.randomUUID();
      const member = {
        id: memberId,
        event_id: eventId,
        display_name: (displayName || 'Guest').trim().slice(0, 60),
        device_install_id: deviceInstallId,
        device_fingerprint: deviceInstallId,
        role: 'guest',
        status: 'active',
        uploads_muted: false,
        session_version: 1,
        left_at: null,
        leave_retention: null,
        banned_at: null,
        banned_by: null,
        ban_reason: null,
        rejoined_at: null,
        capture_floor_at: null,
        pending_queue_count: 0,
        avatar_color: pickAvatarColor(memberId),
        sync_paused: false,
        wifi_only_video: true,
        joined_at: nowIso,
        last_seen_at: nowIso,
      };
      state.members.push(member);
      const album = ensureAlbumForMember(member);
      await flush();
      return { member, album, rejoined: false };
    },

    // Backward-compatible alias
    async addParticipant({ eventId, displayName, deviceFingerprint }) {
      const { member } = await this.joinEvent({
        eventId,
        displayName,
        deviceInstallId: deviceFingerprint || crypto.randomUUID(),
      });
      return member;
    },

    async getMemberById(id) {
      return state.members.find((m) => m.id === id) || null;
    },

    async getParticipantById(id) {
      return this.getMemberById(id);
    },

    async getAlbumByMemberId(memberId) {
      return state.guestAlbums.find((a) => a.member_id === memberId) || null;
    },

    async getAlbumById(albumId) {
      return state.guestAlbums.find((a) => a.id === albumId) || null;
    },

    async updateMemberHeartbeat(memberId, { pendingQueueCount = 0 } = {}) {
      const member = state.members.find((m) => m.id === memberId);
      if (!member) return null;
      member.last_seen_at = new Date().toISOString();
      member.pending_queue_count = Math.max(0, Number(pendingQueueCount || 0));
      await flush();
      return member;
    },

    async leaveEvent({ eventId, memberId, uploadRetention = 'keep', now = new Date() }) {
      const member = state.members.find((m) => m.id === memberId && m.event_id === eventId);
      if (!member) return null;
      if (member.status === 'left') {
        return {
          member,
          alreadyLeft: true,
          cancelledAssetCount: 0,
          withdrawnAssetCount: 0,
          retainedAssetCount: state.mediaAssets.filter(
            (a) => a.member_id === memberId && a.event_id === eventId && isCountedAsset(a)
          ).length,
          withdrawnStorageKeys: [],
        };
      }

      const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
      let cancelledAssetCount = 0;
      let withdrawnAssetCount = 0;
      const withdrawnStorageKeys = [];

      for (const asset of state.mediaAssets) {
        if (asset.event_id !== eventId || asset.member_id !== memberId) continue;
        if (asset.upload_status === 'presigned' || asset.upload_status === 'uploading') {
          asset.upload_status = 'cancelled';
          asset.cancelled_reason = 'member_left';
          cancelledAssetCount++;
        } else if (
          uploadRetention === 'withdraw' &&
          asset.upload_status === 'completed' &&
          asset.moderation_status !== 'deleted' &&
          asset.moderation_status !== 'withdrawn'
        ) {
          asset.moderation_status = 'withdrawn';
          asset.featured_at = null;
          asset.featured_by = null;
          withdrawnAssetCount++;
          withdrawnStorageKeys.push(asset.storage_key);
        }
      }

      member.status = 'left';
      member.left_at = nowIso;
      member.leave_retention = uploadRetention;
      member.pending_queue_count = 0;
      member.session_version = Number(member.session_version || 1) + 1;

      const album = await this.getAlbumByMemberId(memberId);
      recalcAlbumAndEvent(eventId, album?.id);
      await flush();

      const retainedAssetCount = state.mediaAssets.filter(
        (a) => a.member_id === memberId && a.event_id === eventId && isCountedAsset(a)
      ).length;

      return {
        member,
        alreadyLeft: false,
        cancelledAssetCount,
        withdrawnAssetCount,
        retainedAssetCount,
        withdrawnStorageKeys,
      };
    },

    async listEventMembers(eventId, { status = 'all' } = {}) {
      return state.members
        .filter((m) => m.event_id === eventId && (status === 'all' || m.status === status))
        .map((m) => {
          const album = ensureAlbumForMember(m);
          return {
            id: m.id,
            event_id: m.event_id,
            display_name: m.display_name,
            avatar_color: m.avatar_color || pickAvatarColor(m.id),
            status: m.status,
            uploads_muted: Boolean(m.uploads_muted),
            joined_at: m.joined_at,
            last_seen_at: m.last_seen_at,
            left_at: m.left_at,
            banned_at: m.banned_at,
            ban_reason: m.ban_reason,
            pending_queue_count: Number(m.pending_queue_count || 0),
            album_id: album.id,
            media_count: album.media_count,
            total_bytes: album.total_bytes,
          };
        })
        .sort((a, b) => Date.parse(b.last_seen_at || b.joined_at) - Date.parse(a.last_seen_at || a.joined_at));
    },

    async moderateMember({
      eventId,
      memberId,
      action, // 'ban' | 'unban' | 'remove' | 'mute'
      hostId,
      mediaAction = 'keep', // 'keep' | 'hide' | 'delete'
      reason = null,
      uploadsMuted = false,
      now = new Date(),
    }) {
      const member = state.members.find((m) => m.id === memberId && m.event_id === eventId);
      if (!member) return null;
      const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
      const deletedStorageKeys = [];

      if (action === 'mute') {
        member.uploads_muted = Boolean(uploadsMuted);
        await flush();
        return { member, deletedStorageKeys };
      }

      if (action === 'unban') {
        if (member.status === 'banned') {
          member.status = 'left';
          member.banned_at = null;
          member.banned_by = null;
          member.ban_reason = null;
          member.left_at = nowIso;
          member.session_version = Number(member.session_version || 1) + 1;
          await flush();
        }
        return { member, deletedStorageKeys };
      }

      // 'ban' or 'remove'
      const cancelReason = action === 'ban' ? 'member_banned' : 'member_left';
      for (const asset of state.mediaAssets) {
        if (asset.event_id !== eventId || asset.member_id !== memberId) continue;
        if (asset.upload_status === 'presigned' || asset.upload_status === 'uploading') {
          asset.upload_status = 'cancelled';
          asset.cancelled_reason = cancelReason;
        } else if (
          asset.upload_status === 'completed' &&
          asset.moderation_status !== 'deleted' &&
          asset.moderation_status !== 'withdrawn'
        ) {
          if (mediaAction === 'hide') {
            asset.moderation_status = 'hidden';
            asset.featured_at = null;
            asset.featured_by = null;
          } else if (mediaAction === 'delete') {
            asset.moderation_status = 'deleted';
            asset.upload_status = 'deleted';
            asset.featured_at = null;
            asset.featured_by = null;
            deletedStorageKeys.push(asset.storage_key);
          }
        }
      }

      if (action === 'ban') {
        member.status = 'banned';
        member.banned_at = nowIso;
        member.banned_by = hostId || null;
        member.ban_reason = reason ? String(reason).slice(0, 200) : null;
        member.left_at = null;
      } else {
        member.status = 'left';
        member.left_at = nowIso;
      }
      member.pending_queue_count = 0;
      member.session_version = Number(member.session_version || 1) + 1;

      const album = await this.getAlbumByMemberId(memberId);
      recalcAlbumAndEvent(eventId, album?.id);
      await flush();
      return { member, deletedStorageKeys };
    },

    async findMediaByHash(eventId, sha256Hash) {
      return (
        state.mediaAssets.find(
          (m) =>
            m.event_id === eventId &&
            m.sha256_hash === sha256Hash &&
            m.moderation_status !== 'deleted' &&
            m.moderation_status !== 'withdrawn' &&
            m.upload_status !== 'cancelled' &&
            m.upload_status !== 'deleted'
        ) || null
      );
    },

    async createMediaAsset(assetData) {
      const nowIso = new Date().toISOString();
      const memberId = assetData.member_id || assetData.participant_id;
      const member = state.members.find((m) => m.id === memberId);
      const album = member ? ensureAlbumForMember(member) : null;

      const asset = {
        id: assetData.id || crypto.randomUUID(),
        event_id: assetData.event_id,
        member_id: memberId,
        guest_album_id: album?.id || assetData.guest_album_id,
        storage_key: assetData.storage_key,
        thumbnail_key: assetData.thumbnail_key || null,
        original_filename: assetData.original_filename,
        mime_type: assetData.mime_type,
        size_bytes: Number(assetData.size_bytes),
        sha256_hash: assetData.sha256_hash,
        captured_at: assetData.captured_at,
        presigned_at: assetData.presigned_at || nowIso,
        upload_status: 'presigned',
        moderation_status: 'approved',
        featured_at: null,
        featured_by: null,
        cancelled_reason: null,
        created_at: nowIso,
        confirmed_at: null,
      };
      state.mediaAssets.push(asset);
      state.uploadLogs.push({
        id: crypto.randomUUID(),
        media_asset_id: asset.id,
        status: asset.upload_status,
        attempt_count: 1,
        error_message: null,
        recorded_at: nowIso,
      });
      await flush();
      return asset;
    },

    async getMediaAssetById(id) {
      return state.mediaAssets.find((m) => m.id === id) || null;
    },

    async cancelMediaAsset(mediaId, reason = 'event_ended') {
      const asset = state.mediaAssets.find((m) => m.id === mediaId);
      if (!asset) return null;
      if (asset.upload_status === 'presigned' || asset.upload_status === 'uploading') {
        asset.upload_status = 'cancelled';
        asset.cancelled_reason = reason;
        await flush();
      }
      return asset;
    },

    async confirmMediaAsset(mediaId, metadata = {}) {
      const asset = state.mediaAssets.find((m) => m.id === mediaId);
      if (!asset) return null;
      if (asset.upload_status === 'completed') {
        return enrichMedia(asset);
      }
      if (asset.upload_status !== 'presigned' && asset.upload_status !== 'uploading') {
        throw Object.assign(new Error('Media asset cannot be confirmed from its current state.'), {
          statusCode: 409,
          code: 'INVALID_STATE_TRANSITION',
        });
      }

      const event = state.events.find((e) => e.id === asset.event_id);
      if (
        event &&
        asset.moderation_status !== 'deleted' &&
        asset.moderation_status !== 'withdrawn' &&
        Number(event.used_storage_bytes || 0) + Number(asset.size_bytes || 0) > Number(event.max_storage_bytes)
      ) {
        throw Object.assign(new Error('Uploading this file exceeds the event storage quota.'), {
          statusCode: 413,
          code: 'EVENT_QUOTA_EXCEEDED',
        });
      }

      asset.upload_status = 'completed';
      asset.confirmed_at = new Date().toISOString();
      if (metadata.width) asset.width = metadata.width;
      if (metadata.height) asset.height = metadata.height;
      if (metadata.durationMs) asset.duration_ms = metadata.durationMs;
      if (metadata.thumbnailKey) asset.thumbnail_key = metadata.thumbnailKey;

      recalcAlbumAndEvent(asset.event_id, asset.guest_album_id);
      state.uploadLogs.push({
        id: crypto.randomUUID(),
        media_asset_id: asset.id,
        status: 'completed',
        attempt_count: 1,
        error_message: null,
        recorded_at: asset.confirmed_at,
      });
      await flush();
      return enrichMedia(asset);
    },

    async listEventAlbums(eventId, { forRole = 'host', viewerMemberId = null } = {}) {
      const albums = state.guestAlbums.filter((a) => a.event_id === eventId);
      const rows = [];
      for (const a of albums) {
        const member = state.members.find((m) => m.id === a.member_id);
        const approvedMedia = state.mediaAssets
          .filter(
            (m) =>
              m.guest_album_id === a.id &&
              m.upload_status === 'completed' &&
              m.moderation_status === 'approved'
          )
          .sort((x, y) => Date.parse(y.captured_at) - Date.parse(x.captured_at));

        const coverAsset =
          (a.cover_media_id && state.mediaAssets.find((m) => m.id === a.cover_media_id)) ||
          approvedMedia[0] ||
          null;

        if (forRole === 'guest') {
          const isMine = viewerMemberId === a.member_id;
          if (!isMine && approvedMedia.length === 0) continue;
          rows.push({
            id: a.id,
            display_label: a.display_label,
            avatar_color: member?.avatar_color || pickAvatarColor(a.member_id),
            approved_count: approvedMedia.length,
            cover_storage_key: approvedMedia[0]?.thumbnail_key || approvedMedia[0]?.storage_key || null,
            last_upload_at: a.last_upload_at,
            is_mine: isMine,
          });
        } else {
          rows.push({
            id: a.id,
            member_id: a.member_id,
            display_label: a.display_label,
            avatar_color: member?.avatar_color || pickAvatarColor(a.member_id),
            member_status: member?.status || 'active',
            uploads_muted: Boolean(member?.uploads_muted),
            media_count: a.media_count,
            approved_count: approvedMedia.length,
            total_bytes: a.total_bytes,
            last_upload_at: a.last_upload_at,
            last_seen_at: member?.last_seen_at || null,
            pending_queue_count: Number(member?.pending_queue_count || 0),
            cover_storage_key: coverAsset?.thumbnail_key || coverAsset?.storage_key || null,
          });
        }
      }
      return rows.sort((a, b) => Date.parse(b.last_upload_at || 0) - Date.parse(a.last_upload_at || 0));
    },

    async listAlbumMedia(eventId, albumId, { approvedOnly = false } = {}) {
      return state.mediaAssets
        .filter(
          (m) =>
            m.event_id === eventId &&
            m.guest_album_id === albumId &&
            m.upload_status === 'completed' &&
            (approvedOnly
              ? m.moderation_status === 'approved'
              : m.moderation_status === 'approved' || m.moderation_status === 'hidden')
        )
        .map(enrichMedia)
        .sort((a, b) => Date.parse(b.captured_at) - Date.parse(a.captured_at));
    },

    async listFeaturedMedia(eventId) {
      return state.mediaAssets
        .filter(
          (m) =>
            m.event_id === eventId &&
            m.upload_status === 'completed' &&
            m.moderation_status === 'approved' &&
            Boolean(m.featured_at)
        )
        .map(enrichMedia)
        .sort((a, b) => Date.parse(b.featured_at) - Date.parse(a.featured_at));
    },

    async setMediaFeatured(eventId, mediaId, featured, hostId) {
      const asset = state.mediaAssets.find((m) => m.id === mediaId && m.event_id === eventId);
      if (!asset) return null;
      if (featured) {
        if (asset.upload_status !== 'completed' || asset.moderation_status !== 'approved') {
          throw Object.assign(new Error('Only approved, completed media can be added to Highlights.'), {
            statusCode: 409,
            code: 'MEDIA_NOT_APPROVED',
          });
        }
        if (!asset.featured_at) {
          asset.featured_at = new Date().toISOString();
          asset.featured_by = hostId || null;
          await flush();
        }
      } else if (asset.featured_at) {
        asset.featured_at = null;
        asset.featured_by = null;
        await flush();
      }
      return enrichMedia(asset);
    },

    async setMediaModeration(eventId, mediaId, moderationStatus) {
      const asset = state.mediaAssets.find((m) => m.id === mediaId && m.event_id === eventId);
      if (!asset || asset.moderation_status === 'deleted' || asset.moderation_status === 'withdrawn') {
        return null;
      }
      asset.moderation_status = moderationStatus;
      if (moderationStatus === 'hidden') {
        asset.featured_at = null;
        asset.featured_by = null;
      }
      recalcAlbumAndEvent(eventId, asset.guest_album_id);
      await flush();
      return enrichMedia(asset);
    },

    async listEventMedia(eventId, { includeHidden = false, approvedOnly = false } = {}) {
      return state.mediaAssets
        .filter(
          (m) =>
            m.event_id === eventId &&
            m.upload_status === 'completed' &&
            (approvedOnly
              ? m.moderation_status === 'approved'
              : includeHidden
              ? m.moderation_status === 'approved' || m.moderation_status === 'hidden'
              : m.moderation_status === 'approved')
        )
        .map((m) => {
          const album = state.guestAlbums.find((a) => a.id === m.guest_album_id);
          return {
            ...enrichMedia(m),
            album_label: album?.display_label || 'Guest',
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
        asset.featured_at = null;
        asset.featured_by = null;
        recalcAlbumAndEvent(eventId, asset.guest_album_id);
        await flush();
      }
      return asset;
    },
  };
}
