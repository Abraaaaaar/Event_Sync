import crypto from 'node:crypto';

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

/**
 * Production Supabase PostgreSQL repository using PostgREST over Node 18 native fetch.
 * Mirrors localRepository.js for v2 lifecycle, privacy, per-guest albums, and Event Manager.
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

  function enrichMedia(row) {
    if (!row) return null;
    const memberName = row.event_members?.display_name || row.contributor_name || 'Guest';
    const albumLabel = row.guest_albums?.display_label || memberName;
    const { event_members: _em, guest_albums: _ga, ...rest } = row;
    return {
      ...rest,
      contributor_name: memberName,
      album_label: albumLabel,
      featured: Boolean(rest.featured_at),
    };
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

    async updateEventSettings(eventId, patch) {
      const [updated] = await request(`events?id=eq.${encodeURIComponent(eventId)}`, {
        method: 'PATCH',
        body: { ...patch, updated_at: new Date().toISOString() },
      });
      return updated || null;
    },

    async endEvent(eventId, { mode = 'flush', endedBy = 'host', now = new Date() } = {}) {
      const event = await this.getEventById(eventId);
      if (!event) return null;
      if (event.status === 'ended' || event.status === 'archived') {
        return { event, alreadyEnded: true };
      }
      const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
      const endedIso = new Date(nowMs).toISOString();
      const flushMins = mode === 'hard' ? 0 : Number(event.upload_flush_minutes ?? 15);
      const flushDeadlineIso = new Date(nowMs + flushMins * 60 * 1000).toISOString();

      const updatedRows = await request(
        `events?id=eq.${encodeURIComponent(eventId)}&status=eq.active`,
        {
          method: 'PATCH',
          body: {
            status: 'ended',
            ended_at: endedIso,
            ended_by: endedBy,
            end_mode: mode,
            upload_flush_deadline: flushDeadlineIso,
            updated_at: endedIso,
          },
        }
      );
      if (!updatedRows || updatedRows.length === 0) {
        const fresh = await this.getEventById(eventId);
        return { event: fresh, alreadyEnded: true };
      }
      return { event: updatedRows[0], alreadyEnded: false };
    },

    async archiveEvent(eventId, { now = new Date() } = {}) {
      const event = await this.getEventById(eventId);
      if (!event) return null;
      if (event.status === 'archived') {
        return { event, alreadyArchived: true };
      }
      const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
      const [updated] = await request(`events?id=eq.${encodeURIComponent(eventId)}&status=eq.ended`, {
        method: 'PATCH',
        body: { status: 'archived', archived_at: nowIso, updated_at: nowIso },
      });
      return { event: updated || event, alreadyArchived: !updated };
    },

    async getEndPreview(eventId) {
      const event = await this.getEventById(eventId);
      if (!event) return null;
      const activeMembers =
        (await request(
          `event_members?event_id=eq.${encodeURIComponent(eventId)}&status=eq.active&select=id,pending_queue_count`
        )) || [];
      const membersWithPending = activeMembers.filter((m) => Number(m.pending_queue_count || 0) > 0);
      const reportedPendingItems = membersWithPending.reduce((s, m) => s + Number(m.pending_queue_count || 0), 0);
      const inFlight =
        (await request(
          `media_assets?event_id=eq.${encodeURIComponent(eventId)}&upload_status=in.(presigned,uploading)&select=id`
        )) || [];
      return {
        activeMembers: activeMembers.length,
        membersWithPendingQueue: membersWithPending.length,
        reportedPendingItems,
        inFlightPresigned: inFlight.length,
        lastExportedAt: event.last_exported_at || null,
        uploadFlushMinutes: Number(event.upload_flush_minutes ?? 15),
      };
    },

    async joinEvent({ eventId, displayName, deviceInstallId, now = new Date() }) {
      const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
      const event = await this.getEventById(eventId);
      if (!event) {
        throw Object.assign(new Error('Event not found.'), { statusCode: 404, code: 'EVENT_NOT_FOUND' });
      }

      const existingRows = await request(
        `event_members?event_id=eq.${encodeURIComponent(eventId)}&device_install_id=eq.${encodeURIComponent(
          deviceInstallId
        )}&limit=1`
      );
      const existing = existingRows?.[0] || null;

      if (existing) {
        if (existing.status === 'banned') {
          throw Object.assign(new Error("You can't join this event."), {
            statusCode: 403,
            code: 'MEMBER_BANNED',
          });
        }
        if (existing.status === 'active') {
          const [updated] = await request(`event_members?id=eq.${encodeURIComponent(existing.id)}`, {
            method: 'PATCH',
            body: {
              ...(displayName?.trim() ? { display_name: displayName.trim().slice(0, 60) } : {}),
              last_seen_at: nowIso,
            },
          });
          const album = await this.getAlbumByMemberId(existing.id);
          return { member: updated || existing, album, rejoined: false };
        }
        if (event.joins_locked) {
          throw Object.assign(new Error('The host has paused new joins for this event.'), {
            statusCode: 403,
            code: 'JOINS_LOCKED',
          });
        }
        const [rejoinedMember] = await request(`event_members?id=eq.${encodeURIComponent(existing.id)}`, {
          method: 'PATCH',
          body: {
            status: 'active',
            left_at: null,
            rejoined_at: nowIso,
            capture_floor_at: nowIso,
            session_version: Number(existing.session_version || 1) + 1,
            last_seen_at: nowIso,
            ...(displayName?.trim() ? { display_name: displayName.trim().slice(0, 60) } : {}),
          },
        });
        const album = await this.getAlbumByMemberId(existing.id);
        return { member: rejoinedMember, album, rejoined: true };
      }

      if (event.joins_locked) {
        throw Object.assign(new Error('The host has paused new joins for this event.'), {
          statusCode: 403,
          code: 'JOINS_LOCKED',
        });
      }

      const memberId = crypto.randomUUID();
      const [created] = await request('event_members', {
        method: 'POST',
        body: {
          id: memberId,
          event_id: eventId,
          display_name: (displayName || 'Guest').trim().slice(0, 60),
          device_install_id: deviceInstallId,
          device_fingerprint: deviceInstallId,
          role: 'guest',
          status: 'active',
          uploads_muted: false,
          session_version: 1,
          avatar_color: pickAvatarColor(memberId),
        },
      });
      // Album is auto-provisioned by trg_provision_guest_album
      const album = await this.getAlbumByMemberId(created.id);
      return { member: created, album, rejoined: false };
    },

    async getMemberById(id) {
      const rows = await request(`event_members?id=eq.${encodeURIComponent(id)}&limit=1`);
      return rows?.[0] || null;
    },

    async getParticipantById(id) {
      return this.getMemberById(id);
    },

    async getAlbumByMemberId(memberId) {
      const rows = await request(`guest_albums?member_id=eq.${encodeURIComponent(memberId)}&limit=1`);
      return rows?.[0] || null;
    },

    async getAlbumById(albumId) {
      const rows = await request(`guest_albums?id=eq.${encodeURIComponent(albumId)}&limit=1`);
      return rows?.[0] || null;
    },

    async updateMemberHeartbeat(memberId, { pendingQueueCount = 0 } = {}) {
      const [updated] = await request(`event_members?id=eq.${encodeURIComponent(memberId)}`, {
        method: 'PATCH',
        body: {
          last_seen_at: new Date().toISOString(),
          pending_queue_count: Math.max(0, Number(pendingQueueCount || 0)),
        },
      });
      return updated || null;
    },

    async leaveEvent({ eventId, memberId, uploadRetention = 'keep', now = new Date() }) {
      const member = await this.getMemberById(memberId);
      if (!member || member.event_id !== eventId) return null;
      if (member.status === 'left') {
        return {
          member,
          alreadyLeft: true,
          cancelledAssetCount: 0,
          withdrawnAssetCount: 0,
          retainedAssetCount: 0,
          withdrawnStorageKeys: [],
        };
      }

      const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
      const cancelled =
        (await request(
          `media_assets?event_id=eq.${encodeURIComponent(eventId)}&member_id=eq.${encodeURIComponent(
            memberId
          )}&upload_status=in.(presigned,uploading)`,
          { method: 'PATCH', body: { upload_status: 'cancelled', cancelled_reason: 'member_left' } }
        )) || [];

      let withdrawn = [];
      if (uploadRetention === 'withdraw') {
        withdrawn =
          (await request(
            `media_assets?event_id=eq.${encodeURIComponent(eventId)}&member_id=eq.${encodeURIComponent(
              memberId
            )}&upload_status=eq.completed&moderation_status=in.(approved,hidden)`,
            { method: 'PATCH', body: { moderation_status: 'withdrawn', featured_at: null, featured_by: null } }
          )) || [];
      }

      const [updated] = await request(`event_members?id=eq.${encodeURIComponent(memberId)}`, {
        method: 'PATCH',
        body: {
          status: 'left',
          left_at: nowIso,
          leave_retention: uploadRetention,
          pending_queue_count: 0,
          session_version: Number(member.session_version || 1) + 1,
        },
      });

      const retained =
        (await request(
          `media_assets?event_id=eq.${encodeURIComponent(eventId)}&member_id=eq.${encodeURIComponent(
            memberId
          )}&upload_status=eq.completed&moderation_status=in.(approved,hidden)&select=id`
        )) || [];

      return {
        member: updated || member,
        alreadyLeft: false,
        cancelledAssetCount: cancelled.length,
        withdrawnAssetCount: withdrawn.length,
        retainedAssetCount: retained.length,
        withdrawnStorageKeys: withdrawn.map((w) => w.storage_key),
      };
    },

    async listEventMembers(eventId, { status = 'all' } = {}) {
      const statusFilter = status === 'all' ? '' : `&status=eq.${encodeURIComponent(status)}`;
      const rows =
        (await request(
          `event_members?event_id=eq.${encodeURIComponent(
            eventId
          )}${statusFilter}&select=*,guest_albums(id,media_count,total_bytes)&order=last_seen_at.desc`
        )) || [];
      return rows.map((m) => {
        const album = Array.isArray(m.guest_albums) ? m.guest_albums[0] : m.guest_albums;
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
          album_id: album?.id || null,
          media_count: Number(album?.media_count || 0),
          total_bytes: Number(album?.total_bytes || 0),
        };
      });
    },

    async moderateMember({
      eventId,
      memberId,
      action,
      hostId,
      mediaAction = 'keep',
      reason = null,
      uploadsMuted = false,
      now = new Date(),
    }) {
      const member = await this.getMemberById(memberId);
      if (!member || member.event_id !== eventId) return null;
      const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
      let deletedStorageKeys = [];

      if (action === 'mute') {
        const [updated] = await request(`event_members?id=eq.${encodeURIComponent(memberId)}`, {
          method: 'PATCH',
          body: { uploads_muted: Boolean(uploadsMuted) },
        });
        return { member: updated || member, deletedStorageKeys };
      }

      if (action === 'unban') {
        if (member.status === 'banned') {
          const [updated] = await request(`event_members?id=eq.${encodeURIComponent(memberId)}`, {
            method: 'PATCH',
            body: {
              status: 'left',
              banned_at: null,
              banned_by: null,
              ban_reason: null,
              left_at: nowIso,
              session_version: Number(member.session_version || 1) + 1,
            },
          });
          return { member: updated || member, deletedStorageKeys };
        }
        return { member, deletedStorageKeys };
      }

      const cancelReason = action === 'ban' ? 'member_banned' : 'member_left';
      await request(
        `media_assets?event_id=eq.${encodeURIComponent(eventId)}&member_id=eq.${encodeURIComponent(
          memberId
        )}&upload_status=in.(presigned,uploading)`,
        { method: 'PATCH', body: { upload_status: 'cancelled', cancelled_reason: cancelReason } }
      );

      if (mediaAction === 'hide') {
        await request(
          `media_assets?event_id=eq.${encodeURIComponent(eventId)}&member_id=eq.${encodeURIComponent(
            memberId
          )}&upload_status=eq.completed&moderation_status=eq.approved`,
          { method: 'PATCH', body: { moderation_status: 'hidden', featured_at: null, featured_by: null } }
        );
      } else if (mediaAction === 'delete') {
        const deleted =
          (await request(
            `media_assets?event_id=eq.${encodeURIComponent(eventId)}&member_id=eq.${encodeURIComponent(
              memberId
            )}&upload_status=eq.completed&moderation_status=in.(approved,hidden)`,
            {
              method: 'PATCH',
              body: {
                moderation_status: 'deleted',
                upload_status: 'deleted',
                featured_at: null,
                featured_by: null,
              },
            }
          )) || [];
        deletedStorageKeys = deleted.map((d) => d.storage_key);
      }

      const memberPatch =
        action === 'ban'
          ? {
              status: 'banned',
              banned_at: nowIso,
              banned_by: hostId || null,
              ban_reason: reason ? String(reason).slice(0, 200) : null,
              left_at: null,
              pending_queue_count: 0,
              session_version: Number(member.session_version || 1) + 1,
            }
          : {
              status: 'left',
              left_at: nowIso,
              pending_queue_count: 0,
              session_version: Number(member.session_version || 1) + 1,
            };

      const [updated] = await request(`event_members?id=eq.${encodeURIComponent(memberId)}`, {
        method: 'PATCH',
        body: memberPatch,
      });
      return { member: updated || member, deletedStorageKeys };
    },

    async findMediaByHash(eventId, sha256Hash) {
      const rows = await request(
        `media_assets?event_id=eq.${encodeURIComponent(eventId)}&sha256_hash=eq.${encodeURIComponent(
          sha256Hash
        )}&moderation_status=not.in.(deleted,withdrawn)&upload_status=not.in.(cancelled,deleted)&limit=1`
      );
      return rows?.[0] || null;
    },

    async createMediaAsset(assetData) {
      const [created] = await request('media_assets', {
        method: 'POST',
        body: {
          id: assetData.id || crypto.randomUUID(),
          event_id: assetData.event_id,
          member_id: assetData.member_id || assetData.participant_id,
          guest_album_id: assetData.guest_album_id,
          storage_key: assetData.storage_key,
          original_filename: assetData.original_filename,
          mime_type: assetData.mime_type,
          size_bytes: Number(assetData.size_bytes),
          sha256_hash: assetData.sha256_hash,
          captured_at: assetData.captured_at,
        },
      });
      return created;
    },

    async getMediaAssetById(id) {
      const rows = await request(`media_assets?id=eq.${encodeURIComponent(id)}&limit=1`);
      return rows?.[0] || null;
    },

    async cancelMediaAsset(mediaId, reason = 'event_ended') {
      const [updated] = await request(
        `media_assets?id=eq.${encodeURIComponent(mediaId)}&upload_status=in.(presigned,uploading)`,
        { method: 'PATCH', body: { upload_status: 'cancelled', cancelled_reason: reason } }
      );
      return updated || null;
    },

    async confirmMediaAsset(mediaId, metadata = {}) {
      const existing = await this.getMediaAssetById(mediaId);
      if (!existing) return null;
      if (existing.upload_status === 'completed') return enrichMedia(existing);

      const updatedRows = await request(
        `media_assets?id=eq.${encodeURIComponent(mediaId)}&upload_status=in.(presigned,uploading)`,
        {
          method: 'PATCH',
          body: {
            upload_status: 'completed',
            confirmed_at: new Date().toISOString(),
            ...(metadata.width ? { width: metadata.width } : {}),
            ...(metadata.height ? { height: metadata.height } : {}),
            ...(metadata.durationMs ? { duration_ms: metadata.durationMs } : {}),
            ...(metadata.thumbnailKey ? { thumbnail_key: metadata.thumbnailKey } : {}),
          },
        }
      );
      // Counters are updated atomically by trg_apply_media_counters
      return enrichMedia(updatedRows?.[0] || existing);
    },

    async listEventAlbums(eventId, { forRole = 'host', viewerMemberId = null } = {}) {
      const albums =
        (await request(
          `guest_albums?event_id=eq.${encodeURIComponent(
            eventId
          )}&select=*,event_members(status,uploads_muted,avatar_color,last_seen_at,pending_queue_count)&order=last_upload_at.desc.nullslast`
        )) || [];

      const rows = [];
      for (const a of albums) {
        const m = Array.isArray(a.event_members) ? a.event_members[0] : a.event_members;
        const approvedMedia =
          (await request(
            `media_assets?guest_album_id=eq.${encodeURIComponent(
              a.id
            )}&upload_status=eq.completed&moderation_status=eq.approved&select=id,storage_key,thumbnail_key&order=captured_at.desc`
          )) || [];

        if (forRole === 'guest') {
          const isMine = viewerMemberId === a.member_id;
          if (!isMine && approvedMedia.length === 0) continue;
          rows.push({
            id: a.id,
            display_label: a.display_label,
            avatar_color: m?.avatar_color || pickAvatarColor(a.member_id),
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
            avatar_color: m?.avatar_color || pickAvatarColor(a.member_id),
            member_status: m?.status || 'active',
            uploads_muted: Boolean(m?.uploads_muted),
            media_count: Number(a.media_count || 0),
            approved_count: approvedMedia.length,
            total_bytes: Number(a.total_bytes || 0),
            last_upload_at: a.last_upload_at,
            last_seen_at: m?.last_seen_at || null,
            pending_queue_count: Number(m?.pending_queue_count || 0),
            cover_storage_key: approvedMedia[0]?.thumbnail_key || approvedMedia[0]?.storage_key || null,
          });
        }
      }
      return rows;
    },

    async listAlbumMedia(eventId, albumId, { approvedOnly = false } = {}) {
      const modFilter = approvedOnly ? 'moderation_status=eq.approved' : 'moderation_status=in.(approved,hidden)';
      const rows =
        (await request(
          `media_assets?event_id=eq.${encodeURIComponent(eventId)}&guest_album_id=eq.${encodeURIComponent(
            albumId
          )}&upload_status=eq.completed&${modFilter}&select=*,event_members(display_name)&order=captured_at.desc`
        )) || [];
      return rows.map(enrichMedia);
    },

    async listFeaturedMedia(eventId) {
      const rows =
        (await request(
          `media_assets?event_id=eq.${encodeURIComponent(
            eventId
          )}&upload_status=eq.completed&moderation_status=eq.approved&featured_at=not.is.null&select=*,event_members(display_name)&order=featured_at.desc`
        )) || [];
      return rows.map(enrichMedia);
    },

    async setMediaFeatured(eventId, mediaId, featured, hostId) {
      const asset = await this.getMediaAssetById(mediaId);
      if (!asset || asset.event_id !== eventId) return null;
      if (featured && (asset.upload_status !== 'completed' || asset.moderation_status !== 'approved')) {
        throw Object.assign(new Error('Only approved, completed media can be added to Highlights.'), {
          statusCode: 409,
          code: 'MEDIA_NOT_APPROVED',
        });
      }
      const [updated] = await request(`media_assets?id=eq.${encodeURIComponent(mediaId)}`, {
        method: 'PATCH',
        body: featured
          ? { featured_at: new Date().toISOString(), featured_by: hostId || null }
          : { featured_at: null, featured_by: null },
      });
      return enrichMedia(updated || asset);
    },

    async setMediaModeration(eventId, mediaId, moderationStatus) {
      const [updated] = await request(
        `media_assets?id=eq.${encodeURIComponent(mediaId)}&event_id=eq.${encodeURIComponent(
          eventId
        )}&moderation_status=not.in.(deleted,withdrawn)`,
        {
          method: 'PATCH',
          body: {
            moderation_status: moderationStatus,
            ...(moderationStatus === 'hidden' ? { featured_at: null, featured_by: null } : {}),
          },
        }
      );
      return updated ? enrichMedia(updated) : null;
    },

    async listEventMedia(eventId, { includeHidden = false } = {}) {
      const modFilter = includeHidden ? 'moderation_status=in.(approved,hidden)' : 'moderation_status=eq.approved';
      const rows =
        (await request(
          `media_assets?event_id=eq.${encodeURIComponent(
            eventId
          )}&upload_status=eq.completed&${modFilter}&select=*,event_members(display_name),guest_albums(display_label)&order=captured_at.desc`
        )) || [];
      return rows.map(enrichMedia);
    },

    async deleteMediaAsset(eventId, mediaId) {
      const [updated] = await request(
        `media_assets?id=eq.${encodeURIComponent(mediaId)}&event_id=eq.${encodeURIComponent(eventId)}`,
        {
          method: 'PATCH',
          body: { moderation_status: 'deleted', upload_status: 'deleted', featured_at: null, featured_by: null },
        }
      );
      return updated || null;
    },
  };
}
