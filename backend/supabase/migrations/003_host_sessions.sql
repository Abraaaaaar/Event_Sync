-- Unix milliseconds. Grant only backend access to token digests.
BEGIN;
CREATE TABLE public.host_sessions (
  refresh_hash text PRIMARY KEY,
  access_hash text UNIQUE NOT NULL,
  host_id uuid NOT NULL REFERENCES public.hosts(id) ON DELETE CASCADE,
  access_until bigint NOT NULL,
  refresh_until bigint NOT NULL CHECK (refresh_until >= access_until)
);
CREATE INDEX host_sessions_expiry ON public.host_sessions(refresh_until);
CREATE INDEX host_sessions_host ON public.host_sessions(host_id);
ALTER TABLE public.host_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.host_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.host_sessions TO service_role;
COMMIT;
