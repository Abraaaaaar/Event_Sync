-- EventSync Database Schema Migration 002
-- Lifecycle (Leave / End / Archive), Main Gallery Visibility, Per-Guest Albums,
-- and Event Manager Member Moderation (Ban / Unban / Remove / Mute / Invite Lock)

-- Requires committed 001, including the cancelled enum label.

-- ============================================================================
-- 1. RENAME PARTICIPANTS -> MEMBERS
-- ============================================================================
ALTER TABLE public.event_participants RENAME TO event_members;
ALTER INDEX IF EXISTS idx_participants_event_id RENAME TO idx_members_event_id;
ALTER TABLE public.media_assets RENAME COLUMN participant_id TO member_id;
ALTER INDEX IF EXISTS idx_media_participant_id RENAME TO idx_media_member_id;

-- ============================================================================
-- 2. EVENTS LIFECYCLE & PRIVACY COLUMNS
-- ============================================================================
ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS allow_guest_view_main_gallery BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS allow_guest_withdraw_on_leave BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS joins_locked BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS upload_flush_minutes INTEGER NOT NULL DEFAULT 15 CHECK (upload_flush_minutes BETWEEN 0 AND 60),
  ADD COLUMN IF NOT EXISTS confirm_grace_seconds INTEGER NOT NULL DEFAULT 300 CHECK (confirm_grace_seconds BETWEEN 60 AND 3600),
  ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ended_by TEXT CHECK (ended_by IN ('host', 'schedule')),
  ADD COLUMN IF NOT EXISTS end_mode TEXT CHECK (end_mode IN ('flush', 'hard')),
  ADD COLUMN IF NOT EXISTS upload_flush_deadline TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_exported_at TIMESTAMPTZ;

ALTER TABLE public.events DROP CONSTRAINT IF EXISTS events_lifecycle_consistent;
ALTER TABLE public.events ADD CONSTRAINT events_lifecycle_consistent CHECK (
  (status IN ('scheduled', 'active') AND ended_at IS NULL AND upload_flush_deadline IS NULL)
  OR (status IN ('ended', 'archived') AND ended_at IS NOT NULL AND upload_flush_deadline IS NOT NULL
      AND end_mode IS NOT NULL AND ended_by IS NOT NULL)
);

ALTER TABLE public.events DROP CONSTRAINT IF EXISTS events_archived_consistent;
ALTER TABLE public.events ADD CONSTRAINT events_archived_consistent CHECK (
  (status = 'archived') = (archived_at IS NOT NULL)
);

ALTER TABLE public.events DROP CONSTRAINT IF EXISTS events_storage_quota_cap;
ALTER TABLE public.events ADD CONSTRAINT events_storage_quota_cap CHECK (
  used_storage_bytes <= max_storage_bytes
);

-- ============================================================================
-- 3. EVENT MEMBERS (REVOCATION, BAN, MUTE, DEVICE IDEMPOTENCY)
-- ============================================================================
ALTER TABLE public.event_members
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left', 'banned')),
  ADD COLUMN IF NOT EXISTS uploads_muted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS device_install_id TEXT,
  ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 1 CHECK (session_version >= 1),
  ADD COLUMN IF NOT EXISTS left_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS leave_retention TEXT CHECK (leave_retention IN ('keep', 'withdraw')),
  ADD COLUMN IF NOT EXISTS banned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS banned_by UUID REFERENCES public.hosts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ban_reason TEXT,
  ADD COLUMN IF NOT EXISTS rejoined_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS capture_floor_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pending_queue_count INTEGER NOT NULL DEFAULT 0 CHECK (pending_queue_count >= 0),
  ADD COLUMN IF NOT EXISTS avatar_color TEXT;

UPDATE public.event_members
  SET device_install_id = COALESCE(device_fingerprint, id::text)
  WHERE device_install_id IS NULL;

ALTER TABLE public.event_members ALTER COLUMN device_install_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_members_event_device ON public.event_members(event_id, device_install_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_members_id_event ON public.event_members(id, event_id);

ALTER TABLE public.event_members DROP CONSTRAINT IF EXISTS members_left_consistent;
ALTER TABLE public.event_members ADD CONSTRAINT members_left_consistent
  CHECK ((status = 'left') = (left_at IS NOT NULL));

ALTER TABLE public.event_members DROP CONSTRAINT IF EXISTS members_banned_consistent;
ALTER TABLE public.event_members ADD CONSTRAINT members_banned_consistent
  CHECK ((status = 'banned') = (banned_at IS NOT NULL));

-- ============================================================================
-- 4. GUEST ALBUMS (1:1 WITH EVENT MEMBERS)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.guest_albums (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  member_id UUID NOT NULL,
  display_label TEXT NOT NULL CHECK (char_length(display_label) BETWEEN 1 AND 60),
  cover_media_id UUID,
  media_count INTEGER NOT NULL DEFAULT 0 CHECK (media_count >= 0),
  total_bytes BIGINT NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  last_upload_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_album_member UNIQUE (member_id),
  CONSTRAINT uq_album_id_event_member UNIQUE (id, event_id, member_id),
  CONSTRAINT fk_album_member FOREIGN KEY (member_id, event_id)
    REFERENCES public.event_members(id, event_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_albums_event ON public.guest_albums(event_id, last_upload_at DESC);

CREATE OR REPLACE FUNCTION public.provision_guest_album() RETURNS trigger SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public.guest_albums (event_id, member_id, display_label)
  VALUES (NEW.event_id, NEW.id, NEW.display_name)
  ON CONFLICT (member_id) DO NOTHING;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_provision_guest_album ON public.event_members;
CREATE TRIGGER trg_provision_guest_album
  AFTER INSERT ON public.event_members
  FOR EACH ROW EXECUTE FUNCTION public.provision_guest_album();

INSERT INTO public.guest_albums (event_id, member_id, display_label)
  SELECT event_id, id, display_name FROM public.event_members
  ON CONFLICT (member_id) DO NOTHING;

-- ============================================================================
-- 5. MEDIA ASSETS (ALBUM ISOLATION, HIGHLIGHTS, CANCELLATION)
-- ============================================================================
ALTER TABLE public.media_assets
  ADD COLUMN IF NOT EXISTS cleanup_due_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS guest_album_id UUID,
  ADD COLUMN IF NOT EXISTS presigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS featured_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS featured_by UUID REFERENCES public.hosts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancelled_reason TEXT CHECK (cancelled_reason IN ('member_left', 'member_banned', 'event_ended'));

UPDATE public.media_assets m
  SET guest_album_id = a.id
  FROM public.guest_albums a
  WHERE a.member_id = m.member_id AND m.guest_album_id IS NULL;

ALTER TABLE public.media_assets ALTER COLUMN guest_album_id SET NOT NULL;

ALTER TABLE public.media_assets DROP CONSTRAINT IF EXISTS fk_media_album_owner;
ALTER TABLE public.media_assets ADD CONSTRAINT fk_media_album_owner
  FOREIGN KEY (guest_album_id, event_id, member_id)
  REFERENCES public.guest_albums(id, event_id, member_id) ON DELETE CASCADE;

ALTER TABLE public.media_assets DROP CONSTRAINT IF EXISTS media_assets_moderation_status_check;
ALTER TABLE public.media_assets ADD CONSTRAINT media_assets_moderation_status_check
  CHECK (moderation_status IN ('approved', 'hidden', 'deleted', 'withdrawn'));

ALTER TABLE public.media_assets DROP CONSTRAINT IF EXISTS media_featured_only_when_visible;
ALTER TABLE public.media_assets ADD CONSTRAINT media_featured_only_when_visible
  CHECK (featured_at IS NULL OR (moderation_status = 'approved' AND upload_status = 'completed'));

ALTER TABLE public.media_assets DROP CONSTRAINT IF EXISTS unique_event_media_hash;
CREATE UNIQUE INDEX IF NOT EXISTS uq_media_live_hash ON public.media_assets(event_id, sha256_hash)
  WHERE moderation_status NOT IN ('deleted', 'withdrawn')
    AND upload_status NOT IN ('cancelled', 'deleted');

CREATE INDEX IF NOT EXISTS idx_media_album
  ON public.media_assets(guest_album_id, upload_status, moderation_status, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_featured
  ON public.media_assets(event_id, featured_at DESC) WHERE featured_at IS NOT NULL;

ALTER TABLE public.guest_albums DROP CONSTRAINT IF EXISTS fk_album_cover;
ALTER TABLE public.guest_albums ADD CONSTRAINT fk_album_cover
  FOREIGN KEY (cover_media_id) REFERENCES public.media_assets(id) ON DELETE SET NULL;

-- ============================================================================
-- 6. LIFECYCLE FUNCTIONS, TRIGGERS & ATOMIC COUNTERS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.event_upload_phase(e public.events, at TIMESTAMPTZ DEFAULT NOW())
RETURNS TEXT LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE
    WHEN e.status = 'archived' THEN 'archived'
    WHEN at < e.starts_at THEN 'not_started'
    WHEN e.status = 'active' AND at <= e.ends_at THEN 'open'
    WHEN at <= COALESCE(e.upload_flush_deadline, e.ends_at + make_interval(mins => e.upload_flush_minutes)) THEN 'flush'
    ELSE 'closed'
  END
$$;

CREATE OR REPLACE FUNCTION public.enforce_media_insert() RETURNS trigger SET search_path = pg_catalog, public AS $$
DECLARE
  e public.events;
  m public.event_members;
  eff_end TIMESTAMPTZ;
  phase TEXT;
BEGIN
  SELECT * INTO e FROM public.events WHERE id = NEW.event_id FOR SHARE;
  SELECT * INTO m FROM public.event_members WHERE id = NEW.member_id AND event_id = NEW.event_id FOR SHARE;
  IF m.id IS NULL THEN RAISE EXCEPTION 'MEMBERSHIP_REVOKED' USING ERRCODE = 'P0001'; END IF;
  IF m.status = 'banned' THEN RAISE EXCEPTION 'MEMBER_BANNED' USING ERRCODE = 'P0001'; END IF;
  IF m.status <> 'active' THEN RAISE EXCEPTION 'MEMBERSHIP_REVOKED' USING ERRCODE = 'P0001'; END IF;
  IF m.uploads_muted THEN RAISE EXCEPTION 'MEMBER_UPLOAD_MUTED' USING ERRCODE = 'P0001'; END IF;

  phase := public.event_upload_phase(e);
  IF phase NOT IN ('open', 'flush') THEN RAISE EXCEPTION 'EVENT_ENDED' USING ERRCODE = 'P0001'; END IF;

  IF NEW.captured_at < e.starts_at THEN
    RAISE EXCEPTION 'BEFORE_EVENT_WINDOW' USING ERRCODE = 'P0001';
  END IF;
  eff_end := LEAST(e.ends_at, COALESCE(e.ended_at, e.ends_at)) + INTERVAL '120 seconds';
  IF NEW.captured_at > eff_end THEN RAISE EXCEPTION 'CAPTURED_AFTER_EVENT_END' USING ERRCODE = 'P0001'; END IF;
  IF m.capture_floor_at IS NOT NULL AND NEW.captured_at < m.capture_floor_at THEN
    RAISE EXCEPTION 'CAPTURED_BEFORE_REJOIN' USING ERRCODE = 'P0001';
  END IF;

  SELECT id INTO NEW.guest_album_id FROM public.guest_albums WHERE member_id = NEW.member_id;
  NEW.presigned_at := NOW();
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_enforce_media_insert ON public.media_assets;
CREATE TRIGGER trg_enforce_media_insert
  BEFORE INSERT ON public.media_assets
  FOR EACH ROW EXECUTE FUNCTION public.enforce_media_insert();

CREATE OR REPLACE FUNCTION public.enforce_media_confirm() RETURNS trigger SET search_path = pg_catalog, public AS $$
DECLARE
  e public.events;
  m public.event_members;
  flush_deadline TIMESTAMPTZ;
BEGIN
  IF NEW.upload_status = 'completed' AND OLD.upload_status <> 'completed' THEN
    IF OLD.upload_status NOT IN ('presigned', 'uploading') THEN
      RAISE EXCEPTION 'INVALID_STATE_TRANSITION' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO e FROM public.events WHERE id = NEW.event_id FOR UPDATE;
    SELECT * INTO m FROM public.event_members WHERE id = NEW.member_id FOR SHARE;
    IF m.uploads_muted THEN RAISE EXCEPTION 'MEMBER_UPLOAD_MUTED'; END IF;
    IF e.used_storage_bytes + NEW.size_bytes > e.max_storage_bytes THEN
      RAISE EXCEPTION 'EVENT_QUOTA_EXCEEDED';
    END IF;
    IF m.status = 'banned' THEN RAISE EXCEPTION 'MEMBER_BANNED' USING ERRCODE = 'P0001'; END IF;
    IF m.status <> 'active' THEN RAISE EXCEPTION 'MEMBERSHIP_REVOKED' USING ERRCODE = 'P0001'; END IF;
    IF e.status = 'archived' THEN RAISE EXCEPTION 'EVENT_ARCHIVED' USING ERRCODE = 'P0001'; END IF;
    flush_deadline := COALESCE(e.upload_flush_deadline, e.ends_at + make_interval(mins => e.upload_flush_minutes));
    IF OLD.presigned_at > flush_deadline
       OR NOW() > flush_deadline + make_interval(secs => e.confirm_grace_seconds) THEN
      RAISE EXCEPTION 'EVENT_ENDED' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_enforce_media_confirm ON public.media_assets;
CREATE TRIGGER trg_enforce_media_confirm
  BEFORE UPDATE OF upload_status ON public.media_assets
  FOR EACH ROW EXECUTE FUNCTION public.enforce_media_confirm();

-- Atomic delta counters for events.used_storage_bytes and guest_albums
CREATE OR REPLACE FUNCTION public.apply_media_counters() RETURNS trigger SET search_path = pg_catalog, public AS $$
DECLARE
  was_counted BOOLEAN := FALSE;
  is_counted BOOLEAN := FALSE;
  delta_count INTEGER := 0;
  delta_bytes BIGINT := 0;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    was_counted := (OLD.upload_status = 'completed' AND OLD.moderation_status IN ('approved', 'hidden'));
  END IF;
  is_counted := (NEW.upload_status = 'completed' AND NEW.moderation_status IN ('approved', 'hidden'));

  IF is_counted AND NOT was_counted THEN
    delta_count := 1;
    delta_bytes := NEW.size_bytes;
  ELSIF was_counted AND NOT is_counted THEN
    delta_count := -1;
    delta_bytes := -OLD.size_bytes;
  END IF;

  IF delta_count <> 0 THEN
    UPDATE public.events
      SET used_storage_bytes = GREATEST(0, used_storage_bytes + delta_bytes),
          updated_at = NOW()
      WHERE id = NEW.event_id;

    UPDATE public.guest_albums
      SET media_count = GREATEST(0, media_count + delta_count),
          total_bytes = GREATEST(0, total_bytes + delta_bytes),
          last_upload_at = CASE WHEN delta_count > 0 THEN GREATEST(COALESCE(last_upload_at, NEW.captured_at), NOW()) ELSE last_upload_at END,
          cover_media_id = CASE WHEN delta_count > 0 AND cover_media_id IS NULL THEN NEW.id ELSE cover_media_id END,
          updated_at = NOW()
      WHERE id = NEW.guest_album_id;
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_apply_media_counters ON public.media_assets;
CREATE TRIGGER trg_apply_media_counters
  AFTER INSERT OR UPDATE OF upload_status, moderation_status ON public.media_assets
  FOR EACH ROW EXECUTE FUNCTION public.apply_media_counters();

-- ============================================================================
-- 7. GALLERY VISIBILITY POLICY & RLS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.can_view_main_gallery(p_member UUID, p_event UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.event_members m
    JOIN public.events e ON e.id = m.event_id
    WHERE m.id = p_member
      AND m.event_id = p_event
      AND m.status = 'active'
      AND e.status <> 'archived'
      AND e.allow_guest_view_main_gallery = TRUE
  )
$$;

ALTER TABLE public.guest_albums ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "albums_host_all" ON public.guest_albums;
CREATE POLICY "albums_host_all" ON public.guest_albums
  FOR ALL USING (
    EXISTS (SELECT 1 FROM public.events e WHERE e.id = guest_albums.event_id AND e.host_id = auth.uid())
  );

DROP POLICY IF EXISTS "albums_guest_select" ON public.guest_albums;
CREATE POLICY "albums_guest_select" ON public.guest_albums
  FOR SELECT USING (
    member_id::text = (auth.jwt() ->> 'member_id')
    OR public.can_view_main_gallery((auth.jwt() ->> 'member_id')::uuid, event_id)
  );

DROP POLICY IF EXISTS "media_guest_select" ON public.media_assets;
CREATE POLICY "media_guest_select" ON public.media_assets
  FOR SELECT USING (
    member_id::text = (auth.jwt() ->> 'member_id')
    OR (
      upload_status = 'completed'
      AND moderation_status = 'approved'
      AND public.can_view_main_gallery((auth.jwt() ->> 'member_id')::uuid, event_id)
    )
  );

-- Backend-only transaction for leave and host moderation. Lock the event first
-- so policy, cancellation, counters and session revocation commit together.
CREATE FUNCTION public.change_membership(
  p_event uuid, p_member uuid, p_action text, p_media text,
  p_host uuid, p_version integer, p_muted boolean, p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  e public.events;
  m public.event_members;
  keys text[] := '{}';
  cancelled_count integer := 0;
  retained_count integer := 0;
BEGIN
  SELECT * INTO e FROM public.events WHERE id=p_event FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EVENT_NOT_FOUND'; END IF;
  SELECT * INTO m FROM public.event_members WHERE event_id=p_event AND id=p_member FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBERSHIP_REVOKED'; END IF;
  IF p_action='leave' THEN
    IF m.session_version IS DISTINCT FROM p_version OR m.status <> 'active' THEN
      RAISE EXCEPTION 'SESSION_REVOKED';
    END IF;
    IF p_media='withdraw' AND (NOT e.allow_guest_withdraw_on_leave OR
        public.event_upload_phase(e) NOT IN ('open','flush')) THEN
      RAISE EXCEPTION 'WITHDRAW_NOT_ALLOWED';
    END IF;
    IF p_media NOT IN ('keep','withdraw') THEN RAISE EXCEPTION 'INVALID_STATE_TRANSITION'; END IF;
  ELSE
    IF e.host_id IS DISTINCT FROM p_host THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF e.status='archived' THEN RAISE EXCEPTION 'EVENT_ARCHIVED'; END IF;
    IF p_media NOT IN ('keep','hide','delete') THEN RAISE EXCEPTION 'INVALID_STATE_TRANSITION'; END IF;
  END IF;
  IF p_action='mute' THEN
    UPDATE public.event_members SET uploads_muted=p_muted WHERE id=p_member RETURNING * INTO m;
  ELSIF p_action='unban' THEN
    IF m.status='banned' THEN
      UPDATE public.event_members SET status='left', banned_at=NULL, banned_by=NULL,
        ban_reason=NULL, left_at=now(), session_version=session_version+1
        WHERE id=p_member RETURNING * INTO m;
    END IF;
  ELSIF p_action IN ('leave','ban','remove') THEN
    IF m.status='banned' AND p_action='remove' THEN RAISE EXCEPTION 'MEMBER_BANNED'; END IF;
    UPDATE public.media_assets SET upload_status='cancelled',
      cancelled_reason=CASE WHEN p_action='ban' THEN 'member_banned' ELSE 'member_left' END
      WHERE member_id=p_member AND event_id=p_event AND upload_status IN ('presigned','uploading');
    GET DIAGNOSTICS cancelled_count = ROW_COUNT;
    IF p_media='hide' THEN
      UPDATE public.media_assets SET moderation_status='hidden', featured_at=NULL, featured_by=NULL
        WHERE member_id=p_member AND upload_status='completed' AND moderation_status='approved';
    ELSIF p_media IN ('withdraw','delete') THEN
      WITH changed AS (
        UPDATE public.media_assets SET featured_at=NULL, featured_by=NULL,
          moderation_status=CASE WHEN p_media='delete' THEN 'deleted' ELSE 'withdrawn' END,
          upload_status=CASE WHEN p_media='delete' THEN 'deleted' ELSE upload_status END
          WHERE member_id=p_member AND upload_status='completed' AND moderation_status IN ('approved','hidden')
          RETURNING storage_key
      ) SELECT coalesce(array_agg(storage_key),'{}') INTO keys FROM changed;
    END IF;
    UPDATE public.event_members SET
      status=CASE WHEN p_action='ban' THEN 'banned' ELSE 'left' END,
      banned_at=CASE WHEN p_action='ban' THEN now() END,
      banned_by=CASE WHEN p_action='ban' THEN p_host END,
      ban_reason=CASE WHEN p_action='ban' THEN left(p_reason,200) END,
      left_at=CASE WHEN p_action<>'ban' THEN now() END,
      leave_retention=CASE WHEN p_action='leave' THEN p_media END,
      pending_queue_count=0, session_version=session_version+1
      WHERE id=p_member RETURNING * INTO m;
    SELECT count(*) INTO retained_count FROM public.media_assets
      WHERE member_id=p_member AND upload_status='completed' AND moderation_status IN ('approved','hidden');
  ELSE
    RAISE EXCEPTION 'INVALID_STATE_TRANSITION';
  END IF;
  RETURN jsonb_build_object('member',m,'alreadyLeft',false,'cancelledAssetCount',cancelled_count,
    'retainedAssetCount',retained_count,'withdrawnAssetCount',cardinality(keys),
    'withdrawnStorageKeys',keys,'deletedStorageKeys',keys);
END;
$$;

-- A second, durable sweep after signed PUTs expire covers restarts and late PUTs.
CREATE FUNCTION public.queue_removed_original() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.moderation_status IN ('deleted','withdrawn') OR NEW.upload_status IN ('cancelled','deleted') THEN
    NEW.cleanup_due_at := now() + interval '2 hours';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_queue_removed_original BEFORE UPDATE OF moderation_status, upload_status
  ON public.media_assets FOR EACH ROW EXECUTE FUNCTION public.queue_removed_original();
CREATE INDEX idx_cleanup_due ON public.media_assets(cleanup_due_at, id) WHERE cleanup_due_at IS NOT NULL;

REVOKE ALL ON public.hosts, public.events, public.event_members, public.guest_albums,
  public.media_assets, public.upload_status_logs FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.hosts, public.events, public.event_members,
  public.guest_albums, public.media_assets TO service_role;
REVOKE EXECUTE ON FUNCTION public.change_membership(uuid,uuid,text,text,uuid,integer,boolean,text),
  public.provision_guest_album(), public.event_upload_phase(public.events,timestamptz),
  public.enforce_media_insert(), public.enforce_media_confirm(), public.apply_media_counters(),
  public.can_view_main_gallery(uuid,uuid), public.queue_removed_original()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_membership(uuid,uuid,text,text,uuid,integer,boolean,text),
  public.event_upload_phase(public.events,timestamptz) TO service_role;
