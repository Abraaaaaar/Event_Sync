-- EventSync Database Schema (Supabase / PostgreSQL)
-- Migration: 001_initial_schema.sql

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. HOSTS (extends Supabase auth.users)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.hosts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    plan_tier TEXT NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'pro', 'enterprise')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 2. EVENTS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    host_id UUID NOT NULL REFERENCES public.hosts(id) ON DELETE CASCADE,
    title TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 120),
    description TEXT DEFAULT '',
    invite_code TEXT UNIQUE NOT NULL CHECK (char_length(invite_code) BETWEEN 6 AND 12),
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    max_storage_bytes BIGINT NOT NULL DEFAULT 5368709120, -- 5 GB default
    used_storage_bytes BIGINT NOT NULL DEFAULT 0 CHECK (used_storage_bytes >= 0),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('scheduled', 'active', 'ended', 'archived')),
    allow_cellular_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT valid_event_window CHECK (ends_at > starts_at),
    CONSTRAINT valid_expiry_window CHECK (expires_at >= ends_at)
);

CREATE INDEX IF NOT EXISTS idx_events_host_id ON public.events(host_id);
CREATE INDEX IF NOT EXISTS idx_events_invite_code ON public.events(invite_code);
CREATE INDEX IF NOT EXISTS idx_events_status ON public.events(status);

-- ============================================================================
-- 3. EVENT PARTICIPANTS (Anonymous or named guests)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.event_participants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL DEFAULT 'Guest',
    device_fingerprint TEXT,
    role TEXT NOT NULL DEFAULT 'guest' CHECK (role IN ('host', 'guest')),
    sync_paused BOOLEAN NOT NULL DEFAULT FALSE,
    wifi_only_video BOOLEAN NOT NULL DEFAULT TRUE,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_participants_event_id ON public.event_participants(event_id);

-- ============================================================================
-- 4. UPLOAD STATUS ENUM & MEDIA ASSETS
-- ============================================================================
DO $$ BEGIN
    CREATE TYPE public.upload_status AS ENUM (
        'presigned',
        'uploading',
        'completed',
        'failed',
        'cancelled',
        'deleted'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.media_assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
    participant_id UUID NOT NULL REFERENCES public.event_participants(id) ON DELETE CASCADE,
    storage_key TEXT UNIQUE NOT NULL,
    thumbnail_key TEXT,
    original_filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
    sha256_hash TEXT NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL,
    width INTEGER,
    height INTEGER,
    duration_ms INTEGER,
    upload_status public.upload_status NOT NULL DEFAULT 'presigned',
    moderation_status TEXT NOT NULL DEFAULT 'approved' CHECK (moderation_status IN ('approved', 'hidden', 'deleted')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    confirmed_at TIMESTAMPTZ,
    CONSTRAINT unique_event_media_hash UNIQUE (event_id, sha256_hash)
);

CREATE INDEX IF NOT EXISTS idx_media_event_id ON public.media_assets(event_id);
CREATE INDEX IF NOT EXISTS idx_media_participant_id ON public.media_assets(participant_id);
CREATE INDEX IF NOT EXISTS idx_media_status ON public.media_assets(event_id, upload_status, moderation_status);

-- ============================================================================
-- 5. UPLOAD STATUS AUDIT LOG (tracks retries, failures, and export jobs)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.upload_status_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    media_asset_id UUID NOT NULL REFERENCES public.media_assets(id) ON DELETE CASCADE,
    status public.upload_status NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 1,
    error_message TEXT,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_upload_logs_asset_id ON public.upload_status_logs(media_asset_id);

-- ============================================================================
-- 6. ROW-LEVEL SECURITY (RLS) POLICIES FOR SUPABASE
-- ============================================================================
ALTER TABLE public.hosts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.upload_status_logs ENABLE ROW LEVEL SECURITY;

-- Hosts can manage their own profile and events
CREATE POLICY "hosts_select_own" ON public.hosts
    FOR SELECT USING (auth.uid() = id);

CREATE POLICY "events_host_all" ON public.events
    FOR ALL USING (auth.uid() = host_id);

-- Guests & hosts can read media for events they belong to (enforced by API/JWT)
CREATE POLICY "media_host_all" ON public.media_assets
    FOR ALL USING (
        EXISTS (
            SELECT 1 FROM public.events e
            WHERE e.id = media_assets.event_id AND e.host_id = auth.uid()
        )
    );

-- Apply this file in its own transaction before 002 uses the enum label.
ALTER TYPE public.upload_status ADD VALUE IF NOT EXISTS 'cancelled';
REVOKE ALL ON public.hosts, public.events, public.event_participants,
  public.media_assets, public.upload_status_logs FROM PUBLIC, anon, authenticated;
