# EventSync project context

## Source and release state

The creator identifies the local folder as the latest copy. The uploaded eventsync.zip exceeded the transfer limit, so exact parity remains unknown. The Cloud work used https://github.com/Abraaaaaar/Event_Sync at c31302fee46509a80f873705215398f1be5637c2 on main. Check the current local revision before applying EventSync-c31302f.patch.

| Milestone | Evidence |
|---|---|
| Phase 1, APK v6 | Creator reported successful two-phone testing and stock camera Sync Roll. |
| Phase 2, c31302f | Event Manager, album visibility, member controls, leave, rejoin, end and archive. Nine backend and fifteen mobile tests passed in Cloud. |
| Cloud patch | Fourteen backend and twenty-five mobile tests passed. TypeScript and Android JS bundling succeeded. An independent reader verified three archived originals. R2 used a mock. |
| Local integration, 2026-12-24 | Applied the patch once to clean main at c31302f. All 14 backend and 25 mobile tests, TypeScript and git diff --check passed locally. Changes remain uncommitted. No push, deployment, migration or APK build. |

## Phase A local changes, 2026-12-24

The working tree builds on patched c31302f. Local verification passed with 16 backend tests, 33 mobile tests, TypeScript and Git whitespace checks. No release or migration occurred.

- Presign rejects missing capture times. Confirmation rechecks membership and mute after verifying the original. A muted guest can retry after the host lifts the restriction.
- guestRecovery.js limits watcher session refreshes and guards against applying stale replies. Declining onboarding leaves without enabling sync, including when the server refuses the request.
- The queue treats expired or missing events, invalid capture times, invalid sizes and invalid hashes as permanent failures.
- mediaCleanup.js retries unsuccessful physical removals after delays of 5, 30 and 120 seconds. Restarting the process loses pending timers. Operators must follow up on incomplete removal warnings.
- See [remaining checks](BUG_TRACKER.md) for device and storage validation. The R2 archive size ceiling is unchanged.

## Phase B1 local storage preparation, 2026-12-24

The uncommitted tree passed 28 backend tests and 34 mobile tests, TypeScript and Git whitespace checks. PGlite runs the revised fresh-install SQL with pgcrypto and simulated Supabase roles. PostgREST and R2 tests use mocked HTTP. No hosted SQL, data transfer, deployment or build occurred.

- Use [cloud staging checks](cloud-staging.md) for the new secret-key option, explicit production settings, R2 marker and /ready. Render local mode now requires a deliberate override after verifying a persistent mount. Review configuration before any push.
- The database now commits leave and moderation changes together, checks confirmation and quota rules and tracks removed originals for a later reconciliation pass. The standalone worker defaults to dry run. No worker has been scheduled.
- Fresh projects require the current 001 committed before 002. Existing databases need a separate forward migration review. The earlier Phase A results above are historical.

## Phase B2 staging schema, 2026-12-24

Applied the revised local 001 and 002 separately through the Supabase SQL Editor on eventsync-staging after verifying empty tables. Manual SQL bypasses CLI history. Reconcile migration history before automated deployments and never replay the files here. All six tables have RLS. The local Windows launcher Probe returned HTTP 200 from /ready using the staging database and private R2 marker.

## Phase B3 staging validation, 2026-12-24

The local backend used eventsync-staging and eventsync-media-staging with disposable event 7ccb9a88-4c0c-4d0e-a6ce-324b2887ca05. Two guests uploaded a synthetic JPEG and MP4. Concurrent confirmations, duplicate suppression, private albums, gallery visibility, highlights, moderation and mute enforcement passed. A fresh backend process recovered the same IDs, 17,864 bytes of usage and both originals. The signed GET expired with HTTP 403. Independent ZIP checks verified CRCs and exact bytes. Removing one fixture triggered EXPORT_INCOMPLETE without advancing last_exported_at. The original was restored and verified.

At a 31,000-byte quota one competing upload succeeded and the other returned HTTP 413. Freeing space allowed retry. Withdrawal cancelled pending work and revoked access. The test initially expected capture_floor_at on join. Reading it from GET /me confirmed that pre-rejoin captures were blocked and newer captures allowed. Ban enforcement passed. A simulated deletion failure and advanced clock exercised a scoped retry with real R2 deletion and Supabase marker clearing.

The archived synthetic event retains metadata and zero usage. All six test originals and the test ZIP were confirmed absent from R2. A local PGlite restore verified eight linked rows, counters and keys. Both restored files matched SHA-256. The fixture snapshot is outside Git under handoff/b3-fixtures/b3-27d678c2-e677-478c-b68d-865145ab3056. Full cloud recovery, real provider outages, load, large ZIPs and Android behavior remain unverified.

## Phase B4 production readiness, 2026-12-24

**Hold production changes.** The [Render recovery plan](render-recovery.md) covers immediate preservation, backup verification, isolated restoration, cutover gates and rollback. The deployed revision, remaining data and existing backup coverage are unverified. No production access, backup, transfer or deployment occurred during this review.

Render Free can lose local writes during idle spin-down and lacks shell access. Preserve existing sessions, authorized phone originals and downloaded exports promptly. The local host export creates a ZIP and updates last_exported_at. It excludes hidden items and database state. Full recovery requires a consistent JSON and storage copy or equivalent independent backup. Record gaps privately and obtain an owner decision if only media survives.

The local host sign-in flow still requires proof of email ownership before release. Verify production isolation, recovery targets, matched clients and rollback before enabling writes. The B3 fixture restore covered only disposable staging data.

## Phase B5 preservation, 2026-12-24

Two GET /health attempts returned Render HTTP 502. This does not establish data loss. Live inventory, source equivalence and production backup remain unverified. Preserve host sessions and avoid deployment or restart.

The separate local backend/data tree contains 2 hosts, 6 events, 7 legacy participants, 12 upload logs and 6 approved completed photos across 3 events. All six storage keys and sizes matched 40,884,532 bytes of distinct JPEG originals. The existing export passed CRC checks and its three entries matched local originals. No additional media was recovered from that ZIP.

A Windows DPAPI CurrentUser encrypted ZIP outside Git contains the raw database, six originals, existing export and SHA-256 manifest. All eight source files matched after in-memory decryption and source recheck. Preserve the Windows profile. This same-machine copy still needs independent encrypted storage and recovery testing. Reconcile against authorized live inventories before drawing conclusions about pilot coverage.

### B5 signed-in follow-up, 2026-12-24

Render showed three deployments and a live Node Free service in Singapore on main at a9f6c53fd1a072413b5fddec6f1f4701401face4. After the wake-up screen, GET /health returned ok with local database and local storage at 13:42:27 UTC. The seven-day log view showed repeated application starts. Disk and Shell both require an upgrade. [Render Free storage behavior](https://render.com/docs/free) means writes from prior instances should be treated as lost unless recovered elsewhere. Current event and media counts remain unknown.

The deployed Git tree contains no backend data snapshot. Its API has no full backup or host event-list route. Local export updates last_exported_at and can omit missing originals. Compare any existing host downloads against independent inventories. Do not create fresh sessions or restart the service to check old events. Check the original signed-in host phone, saved exports and participant originals. No live event records or objects were retrieved.

Reverified all eight local files against the decrypted manifest and source. A second encrypted copy in Windows LocalAppData matched the encrypted archive by SHA-256. Both copies depend on the same Windows profile. Off-device recovery and overlap with Render remain unverified.

### B5 closeout, 2026-12-24

The owner saw an event on the Host phone with no previous photos visible. In the mobile source at a9f6c53, AppNavigator restores hostEvent from AsyncStorage and HostGalleryScreen separately requests media from the API. The installed APK and gallery response were not verified. The observation cannot establish whether the server still holds that event or how many files were lost.

Inventory closed with partial recovery. Both encrypted local copies still match the recorded SHA-256. No Render originals were recovered. Keep the phone state and any independent originals or exports. Issue 05 remains open. No data loss acceptance or fresh start has been authorized.

## B6.2 Google host sign-in, local only

Google Sign-In replaces B6.1 email OTP. The Android host flow loads the native Google module on demand, sends only the ID token to POST /auth/host/google and signs out of the SDK after exchange. No Drive scopes or offline Google access are requested. Guests still join by QR or invite code with a display name and consent. They never need Google authentication.

The backend uses google-auth-library to verify the ID token against the configured Web client ID. It requires a valid Google issuer, unexpired token, verified email and subject. The immutable Google subject maps to a namespaced UUIDv8 in the existing host ID field. Profile fields come from Google. Stored profile details reflect first sign-in. A conflicting legacy email returns HOST_LINK_REQUIRED. Do not transfer events by matching email. Legacy accounts and bookmarks need a separately reviewed recovery process.

B6.3 supersedes the original process-local session lifecycle. Saved bookmarks retain email, event and invite details. Previously signed media links follow their own expiry.

### Android staging prerequisites

1. Register the Android package com.eventsync.app with the SHA-1 fingerprint of each signing certificate used for testing. Create a Web OAuth client in the same Google project. See [Expo Google authentication](https://docs.expo.dev/guides/google-authentication/) and [Google backend verification](https://developers.google.com/identity/sign-in/web/backend-auth).
2. Set GOOGLE_WEB_CLIENT_ID on the backend and EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID on mobile to that same public Web client ID. Use an HTTPS staging API. No client secret belongs in mobile. Missing configuration disables host sign-in. Supabase remains a database option.
3. Test with a matching native Android client containing the Google module. Expo Go and older APKs cannot exercise this flow. Test cancellation, returning hosts, a second account, logout, restart and registration-free guest access. No live OAuth settings, data or builds changed. iOS configuration is outside this Android phase.

Local verification passed 35 backend tests, 36 mobile tests, TypeScript, Android JavaScript export and Git whitespace checks. Real Google credentials and physical devices remain untested.

## B6.3 persistent host sessions, local only

Google login creates a separate device session. The app stores only the rotating refresh credential and API origin in Expo SecureStore. Access credentials stay in memory. Startup restores via POST /auth/host/refresh. The client serializes concurrent renewals and retries an authenticated request once after an explicit session expiry response. Guest sessions use their existing flow. Host requests require HTTPS except on loopback.

Access lasts up to one hour. Renewal replaces both credentials without extending the fixed 90-day deadline. Logout removes the local credential and attempts server revocation. An offline logout cannot guarantee remote revocation. A lost rotation response can require fresh sign-in. Avoid restoring old session rows during disaster recovery. Other device sessions remain independent.

The local JSON repository is single-process. Supabase support requires [003_host_sessions.sql](../backend/supabase/migrations/003_host_sessions.sql) after 001 and 002. Only digests are stored. Conditional updates allow one renewal per refresh token. Expired rows are pruned at sign-in. RLS and grants restrict access to the backend. B6.3 tested the schema locally. B6.4 applied it to staging. With a Google client ID configured, readiness checks session schema access.

See [Google OAuth setup](google-oauth.md) before testing. Backend 36/36 and mobile 39/39 passed. Real device SecureStore and Google OAuth remain unverified.

## B6.4 live staging session verification, 2026-12-25

Applied [003_host_sessions.sql](../backend/supabase/migrations/003_host_sessions.sql) once through SQL Editor on eventsync-staging (lzqoealnfhuaslmlprga) after verifying hosts and albums existed and host_sessions was absent. Manual SQL does not register CLI history. Do not replay 003. Confirmed zero initial rows, four indexes, RLS and no direct CRUD privileges for anon or authenticated.

Used a synthetic host and two sessions with the local auth service and live PostgREST. Session inserts targeted only the fixture, bypassing automatic pruning of unrelated expired rows. A fresh Node process recovered the session. Exactly one concurrent refresh succeeded, the deadline stayed fixed and both old credentials were rejected. Logout revoked the rotated credentials while a second session remained valid. A simulated clock checked both expiry boundaries. No real Google sign-in or mobile restore was attempted.

The backend role could remove sessions but received HTTP 403 deleting the synthetic host. Kept grants unchanged. Verified no dependent events or sessions, removed only that host via SQL Editor and confirmed zero matching host and session rows. No existing records were migrated. No deployment or native build occurred.

## B6.5.4 staging Android profile, 2026-12-25

Local changes on work/phase-b6-4 at 626af19 add the staging build profile in mobile/eas.json. It uses internal distribution, Android APK, no development client and the EAS preview environment. Select the **staging** build profile. The separate **preview** build profile and both other existing profiles still target the pilot.

The staging profile supplies https://eventsync-staging.onrender.com and the verified public Google Web client ID directly. The user reported updating Google branding to EventSync. The staging API previously returned HTTP 200 for /health (Supabase and R2) and /ready. Confirm the live revision before testing.

The app retains com.eventsync.app for Google registration. A matching signature can update the pilot in place and reuse its guest queue, sessions and shortcuts. Preserve pilot data and use isolated Android user profiles or clean test devices with disposable media. Avoid clearing pilot data. Verify the actual APK signer matches the registered Android preview fingerprint. No cloud build, installation or device test occurred in this step.

## B6.5.5 Android staging build, 2026-12-25

[EAS build c7628262-76de-4ecd-a07a-be64388d949f](https://expo.dev/accounts/abrar_labib/projects/eventsync/builds/c7628262-76de-4ecd-a07a-be64388d949f) finished for Android 1.0.0 with the staging profile and existing remote signing key. Source was 626af19 plus local B6.5.4 changes. Both public profile variables loaded. The APK link returned HTTP 206 for a range request. No push, deployment, data migration or phone test. Use isolated Android profiles to protect pilot state.

## B6.5.6 first device report, 2026-12-25

The owner installed the staging APK on both phones. Google sign-in, session restoration, event creation, QR guest entry and consent passed. Upload caught up on reopening. A burst changed the Test 01 baseline to 20 photos and 2 videos. Deduplication and R2 checks passed. Supabase showed 22 matching rows among 28 across two events. Verify status counts within the event before attributing deleted or cancelled rows. Gallery reloads blocked browsing past about 14 items, both videos lacked playback and the owner could not locate export. See the tracker for retests. Tests 15 onward remain unreported.

### B6.5.6 follow-up, 2026-12-25

The owner subsequently exported a video and played it smoothly. Exact byte equality remains unverified. The owner reported 23 photos after another capture. Reconcile separately with the earlier 22-item count including two videos. The event expired during Test 15, so the absent sync-on control prevents a pause verdict. Retest in a fresh event.

### B6.5.6 second device report and local UI changes

Owner reported 15–18, 20–22, 24–29 and 31–36 passed on the staging APK. This resolves the expired-event pause retest. Test 19 uploaded on reopen. Test 23 exposed a host Highlights crash and missing guest preview. Test 30 required another Google sign-in after host connectivity loss. Overnight testing remains open.

Local changes group saved host and guest shortcuts in a collapsed Event archive when ended, archived or past their effective end. This changes display only. Guest membership and grace uploads continue under existing rules. The home account initial opens an email and sign-out dialog. Albums and Highlights now mount separate lists to avoid switching column counts in place. Guests can tap approved shared photo highlights for a larger view. These changes are absent from the installed APK and require device validation.

## Developer setup reported by the creator

Windows 11 with Git Bash. The folder is E:\Project\Event Sync\eventsync. In Git Bash use `cd "/e/Project/Event Sync/eventsync"`. The original guide reports Node 26.15.1 under C:\nodejs and npm 11.21.3. Check installed versions. The Cloud tests used Node 24.22.3.

EventSync is a working name. Keep com.eventsync.app, the EAS identity and deep links stable until a deliberate rebrand. The Expo SDK 58 project is @abrar_labib/eventsync, ID 8b8fbadf-bd27-42b8-9c3b-15e482fd0529. The preview profile builds an internal Android APK. Production builds an Android App Bundle.

## Where to look

- mobile/App.tsx and mobile/src/navigation/AppNavigator.tsx handle startup and saved sessions. HostEventManagerScreen and GuestEventHomeScreen are the main event screens. The former GuestCaptureScreen and syncNotification.ts references are historical.
- Under mobile/src/services, mediaWatcher.ts discovers originals, syncEngine.js manages the queue, foregroundSyncService.ts manages watchers and notification actions, sessionLifecycle.ts handles leaving, and api.ts talks to the server.
- backend/src/server.js starts the Node API. app.js handles requests. repositories selects local JSON or Supabase. services handles lifecycle, storage and ZIPs. The patch adds yazl and a backend lockfile.
- The v6 pilot fixed notification startup hangs, QR name prompts, lost sessions, camera memory pressure and Android storage access. Its edit-time workaround could select old personal photos. The newer scanner skips unknown times until a later scan. Successful upload cleanup and Android READ_EXTERNAL_STORAGE already exist in the inspected source.

## Deployment reported by the creator

Render tracks main with backend/ as root, npm install and npm start. The pilot API is https://eventsync-i691.onrender.com with /health. Recheck the B5 revision before any release. Old v6 clients may omit allowGuestViewMainGallery or lack the session version required by Phase 2.

DATABASE_MODE=local and STORAGE_MODE=local use temporary disk on this reported plan. The working tree supports EVENTSYNC_DATA_DIR for a mounted volume. Supabase and R2 have passed scoped staging checks. Production persistence remains pending. Keep secrets outside the repository.

Next, validate Google Sign-In on Android and exercise session renewal. Rehearse paired database and media recovery with disposable data, then test matched clients before any production cutover. Use the release checklist before relying on it for real events.
