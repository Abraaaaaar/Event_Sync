# Phase B storage checks

Phase B1 runs locally. The tests create an ephemeral PGlite database with the pgcrypto extension and stand-ins for Supabase roles and auth functions. Mocked requests cover PostgREST and R2. Nothing in the test commands requires a live project, a real key or an existing event.

## Keep the pilot separate

Render tracks main and the reported local filesystem is temporary. Preserve the phone originals, database and storage tree before any change to that service. Independently open exports and compare counts. Host ZIPs contain approved originals and omit private database state. Verify recovery before retiring the source. An environment change never copies data.

## Later staging setup

1. Use an empty, isolated Supabase project and a private R2 staging bucket. Use a separate API signing secret and disposable files. Keep service credentials off phones and out of Git. Verify the intended project, account and bucket together.
2. Apply the revised 001_initial_schema.sql and commit it before 002_lifecycle_privacy_albums.sql. Run each file as one transaction. These are fresh-install files. An older applied 001 can lack the cancelled enum value and the grants. An installed 002 already renamed tables. Do not replay either file on existing installations. Review a forward migration separately for any existing schema.
3. Check that the Data API exposes the public schema to service_role and refresh its schema cache if needed. Verify anon and authenticated cannot access EventSync tables or execute change_membership. The backend uses its own session tokens and validates access. The host email flow still lacks ownership verification. Restrict staging access and keep real private events out until host verification is implemented.
4. Create a bucket-scoped Object Read & Write credential. Leave public access off. Put a harmless small marker object named eventsync-ready.txt at the bucket root. The current adapter uses the standard account endpoint and region auto.
5. Set backend-only variables using backend/.env.example. Set DATABASE_MODE=supabase, STORAGE_MODE=r2, SUPABASE_URL to the project HTTPS origin, and SUPABASE_SECRET_KEY to the modern secret. Alternatively set only SUPABASE_SERVICE_ROLE_KEY for a legacy service_role JWT. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME and R2_REGION=auto. Keep PRESIGN_EXPIRES_SECONDS between 60 and 3600. Keep the backend clock tolerance at 120 seconds to match the insert trigger.
6. NODE_ENV=production or RENDER=true requires explicit modes, a strong unique AUTH_SECRET of at least 32 characters and PUBLIC_API_BASE_URL set to an HTTPS origin. A local mode also needs ALLOW_LOCAL_PERSISTENCE=true. Only use that override after independently verifying persistent mounts and backups. The flag cannot make an ephemeral disk durable.
7. During authorized staging validation, run a separate backend. GET /health reports configuration. GET /ready reads the media schema and issues an R2 HEAD for the marker, with a five-second cloud timeout and ten-second result cache. A 503 means investigate configuration, connectivity or permissions. A 200 proves read access only. Validate writes and deletions separately.

## Recovery of removed originals

The existing immediate cleanup attempts remain. Supabase also records cleanup_due_at transactionally for cancelled, deleted and withdrawn media. A second pass becomes eligible two hours later, allowing signed PUTs to expire. From backend, node src/reconcile.js reads due rows and prints counts only. It requires cloud configuration and contacts the configured database.

After checking the environment pairing and testing with disposable records, a separately authorized operator can schedule node src/reconcile.js --apply. This permanently deletes qualifying R2 objects. It checks the expected event and asset prefix, current record state and deadline, then clears the marker after success or an already absent object. Failed attempts stay due. Monitor the failure count and process exit status. No schedule is installed by this repository. Pause workers during restores. Reconcile independent backups under the agreed privacy policy.

This sweep excludes ordinary pending uploads, unknown keys, exports and active originals. Inventory abandoned uploads and exported ZIPs separately. Agree on retention before introducing expiry rules. Never expire the entire events prefix to remove ZIPs.

## Release gates

- Exercise joins, rejoining, duplicate uploads, albums, moderation, quota contention, stale confirmations, withdrawal and failed deletes through the real staging API.
- Check actual R2 original bytes, expiry, missing files, download headers and independent archive extraction. Single-PUT archive limits still apply.
- Verify the database and bucket survive a backend restart. Restore independent snapshots to an isolated destination and reconcile object keys, file counts, byte sizes, checksums and permissions.
- Follow [pilot validation](pilot-validation.md) before any release. A production cutover, existing-data transfer and rollback each require their own reviewed plan.
