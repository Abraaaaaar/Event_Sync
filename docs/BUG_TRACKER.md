# EventSync issue tracker

All 40 audit numbers refer to the original report. The Cloud patch is integrated locally. See docs/fix-status.md for implementation details and docs/pilot-validation.md for test procedures.

Open dependency review outside the original audit. Mobile npm ci reported 6 moderate and 8 high vulnerabilities. Review compatibility with Expo SDK 58 before changing dependencies.

| Priority | IDs | Current evidence and remaining action |
|---|---|---|
| P0 | 05 | Release blocked. B5 inventory closed with partial recovery. The Host still sees an event but no prior photos. Render counts are unknown. Preserve local copies and follow the [recovery plan](render-recovery.md) for independent restoration and owner review of gaps. |
| P0 | 20 | Open. Build and install matching Phase 2 preview APKs after checking the backend revision. |
| P0 | 01–04, 08 | Queue tests pass. Test exclusion during transfer, restart, paused captures, old edits, screenshots and downloads on phones. Imported Camera files can qualify. |
| P1 | 06, 10–17 | Synthetic paging passed for 125 items. Check real Camera paths, edits, cache loss, permissions, formats, screen lock and network changes. |
| P1 | 07, 09, 18–19 | Queue recovery tests pass. Verify actual unmute, freed storage, refused leave and reconnection. |
| P1 | 21–24 | Verify multiple saved events, consent, clock warning and capture boundaries. Active backend tolerance defaults to two minutes. |
| P1 | 25–33 | B3 passed small live exports, concurrent uploads and a scoped cleanup retry. Verify device warnings, large archives, load and full database plus object recovery. |
| P2 | 34–38 | Check cold starts, phone API address, code validation, Wi-Fi prompts and scan diagnostics. |
| P2 | 39–40 | Documentation revised. Retain historical ZIPs as reference only. |

Start with the original Android 11 host and Android 17 guest, then swap roles. Record media permissions and battery settings. The original guest baseline used Allow all and Unrestricted. Also test limited permissions and default battery settings with disposable media.

## Phase A follow-up

| IDs | Local changes | Remaining checks |
|---|---|---|
| 07, 09, 10 | Confirmation checks mute again after storage verification. The watcher refreshes /me on foreground recovery and while muted, at most once per 30 seconds per active token. | Mute during a transfer and unmute while outside Event Manager. Confirm one album entry after recovery. |
| 18, 19, 21–24 | Onboarding offers Decline & Leave Event. A refused decline cannot start watchers. Presign requires capture time. The queue rejects expired or missing events and invalid capture time, size or hash. | Decline online and offline, restart before reconnecting and verify no upload. Check phone clocks and event boundaries. |
| 33 | Single deletion, withdrawal and moderation report incomplete removal and retry failed originals three times in memory. | Test live failures. Reconcile removed records with storage after restart or retry exhaustion. |
| 39, 40 | README reflects current screens, local verification and historical ZIPs. | Keep the historical archives separate from active source. |

## Phase B1 follow-up

| IDs | Local evidence | Still open |
|---|---|---|
| 05 | Staging passed readiness, live writes, restart and isolated fixture restore. | Render still uses temporary storage. Full cloud recovery remains untested. |
| 07, 09, 18, 19, 23 | Live paired confirmations, mute during transfer, withdrawal, rejoin cutoff and ban passed. | Check phone queue behavior and first scan after rejoin. |
| 25–33 | Live R2 operations, signed URL expiry, small ZIP integrity, incomplete export handling and scoped cleanup retry passed. | Test large archives, load, abandoned uploads and ZIP expiry before scheduling [reconciliation](cloud-staging.md). |
| 20, 39, 40 | Staging guide added. | Verified host sign-in, provisioning and matched release remain pending. |

## Phase B4 production review

**Hold release.** The reported Free instance may lose files on idle spin-down. Avoid changes to main and Render while preserving accessible copies. No live inventory or backup has been performed. Issue 05 requires a verified recovery point or an explicit owner decision on unrecoverable data, plus a successful isolated cloud restore rehearsal.

The B4 review found email-only host sign-in outside the 40 audit IDs. B6.1 replaces it locally. The deployed pilot still needs a matched release. Keep issue 20 open for device compatibility. Record recovery time, data loss, backup custody and rollback evidence using the [B4 procedure](render-recovery.md).

## B6.2 Google host sign-in

Google Sign-In supersedes B6.1 email OTP locally. Legacy host login, OTP routes and old host JWTs are disabled. Guests still join with an invite and display name. Existing email matches with a different host ID require ownership review. No automatic linking or migration.

Release remains blocked pending OAuth configuration, matching Android signing fingerprints, device verification of sign-in, account switching, logout, expiry and guest joining, and a recovery policy for legacy bookmarks. B6.3 adds persistent renewal locally. Drive consent and transfers remain separate future work.

## B6.3 persistent host sessions

Local implementation complete. Access lasts at most one hour, with rotating refresh tokens usable until 90 days after Google sign-in. Guest joining is unchanged. Issue 05 stays open because persistence requires durable storage. Issue 20 needs a matched native Android client. Follow [Google OAuth setup](google-oauth.md). B6.4 completed staging schema and session verification.

Before release, test real Google sign-in, cold restart, concurrent refresh, offline logout, account switching, guest joining and expiry on devices. Failed delivery after a successful rotation can require another Google sign-in. Revoke outstanding sessions when restoring backups to avoid reinstating old credentials.

## B6.4 staging sessions

Applied 003 once to eventsync-staging only. Live session storage, restart, rotation and revocation passed. Expiry checks used a simulated clock. Both disposable sessions and the synthetic host were removed. Issues 05 and 20 remain open for production recovery and matched Android testing. Google account selection, SecureStore restoration and offline logout still need device verification.

## B6.5.4 staging APK profile

Issue 20 stays open pending a separately authorized native staging build and two-phone validation. Select staging in mobile/eas.json. Check signer, installed build and staging API revision. Isolate pilot app data before testing. Confirm Google host sign-in, cancellation, restart, renewal, logout and switching accounts. Verify registration-free guest joining and disposable uploads reach only staging. Follow [pilot checks](pilot-validation.md) using the staging profile instead of preview.

## B6.5.5 staging build

Issue 20 remains open for installation and physical validation. Android staging build c7628262-76de-4ecd-a07a-be64388d949f finished on 2026-12-25. Verify the signer, staging API, host Google sign-in, session restoration, guest QR join and disposable uploads on both phones.

## B6.5.6 device findings, tests 01–36

- Test 08 passed on reopening only. Background delivery remains unverified. Repeat with the screen locked and record time to catch up.
- Test 09 blocks gallery browsing. After a burst of 20 photos the host sees repeated loading around item 15, roughly every 30 seconds. Album polling is configured for 12 seconds. Check changing signed URLs and full-original thumbnail fallback. Measure network requests and scroll position through several refreshes. Preserve moderation and access changes.
- Test 10 uploaded both videos but showed black previews and no playback. The album renders placeholders. Verify exported files independently, then test thumbnails, playback, audio and seeking on both phones.
- Test 14 partial pass. Owner confirmed smooth playback of an exported video. In-app playback remains broken. Compare extracted file sizes and SHA-256 against originals separately.
- Test 15 passed on repeat after the first event expired. Tests 16–18, 20–22, 24–29 and 31–36 passed per owner, including ZIP export in 27.
- Test 19 caught up after reopening, as in 08. Locked-screen background delivery remains unverified.
- Test 23 partial. Host Gallery → Highlights crashed. Removing via guest album worked. Guest could not preview. Separate list keys and a guest photo viewer are local only. Retest repeated tab switches, direct removal, guest preview, hiding and switching sharing off.
- Test 30 partial. Host was offline around the 65-minute check and needed Google sign-in. Guest stayed connected. Retest host online for 65+ minutes, then separately offline across expiry and reconnect. Check warm resume and cold start independently.
- Test 37 overnight persistence pending. Check the new archive and account menu on a future APK, including opening ended events during upload grace and signing out.

## Verification log

Append one row per check. Keep failures open until retested.

| Date | Issue | Source and APK build | Backend revision | Device | Expected and actual result | Status |
|---|---|---|---|---|---|---|
| 2026-12-24 | Backend | Patched c31302f, no APK | Local patched c31302f | Windows 11 | Clean install succeeded and all 14 tests passed, including mocked R2 | Pass |
| 2026-12-24 | Mobile | Patched c31302f, no APK | Local patched c31302f | Windows 11 | Clean install succeeded and all 25 tests passed | Pass |
| 2026-12-24 | TypeScript | Patched c31302f, no APK | Local patched c31302f | Windows 11 | No compiler errors | Pass |
| 2026-12-24 | Git | Patched c31302f, no APK | Local patched c31302f | Windows 11 | git diff --check and reverse patch check passed | Pass |
| 2026-12-24 | Phase A backend | Local edits, no APK | c31302f + local changes | Windows 11 | npm ci and 16/16 tests passed, including missing capture time, mute during transfer and cleanup retries | Pass |
| 2026-12-24 | Phase A mobile | Local edits, no APK | c31302f + local changes | Windows 11 | npm ci and 33/33 tests passed, including muted recovery, stale responses, declined consent and permanent errors | Pass |
| 2026-12-24 | Phase A TypeScript | Local edits, no APK | c31302f + local changes | Windows 11 | Corrected nullable session handling and reran the compiler successfully | Pass |
| 2026-12-24 | Phase A Git | Local edits, no APK | c31302f + local changes | Windows 11 | git diff --check passed with line-ending warnings | Pass |
| 2026-12-24 | B1 backend | Local edits, no APK | c31302f + local changes | Windows 11 | npm ci and 28/28 tests passed with PGlite and mocked provider calls | Pass |
| 2026-12-24 | B1 mobile | Local edits, no APK | c31302f + local changes | Windows 11 | npm ci and 34/34 tests passed. Existing dependency findings remain open | Pass |
| 2026-12-24 | B1 TypeScript | Local edits, no APK | c31302f + local changes | Windows 11 | No compiler errors | Pass |
| 2026-12-24 | B1 Git | Local edits, no APK | c31302f + local changes | Windows 11 | git diff --check passed with line-ending warnings | Pass |
| 2026-12-24 | B2 staging schema and readiness | Local Windows Probe, no APK | c31302f + local edits | Windows 11 | Six RLS tables, no direct client table access, private R2 marker and Supabase read probe passed. Issue 05 remains open for recovery tests. | Pass |
| 2026-12-24 | B3 live staging | Synthetic JPEG and MP4, no APK | c31302f + local edits | Windows 11 | Supabase and R2 round trip, moderation, quota race, restart, export and cleanup passed. Rechecked rejoin via /me. Six originals and test ZIP confirmed absent after cleanup. | Pass |
| 2026-12-24 | B3 recovery smoke test | Scoped snapshot | c31302f + local edits | Windows 11 | Eight linked rows restored in isolated PGlite. Both local originals matched their SHA-256 hashes. | Pass |
| 2026-12-24 | B4 readiness review | Local code and Render documentation | c31302f + local edits | No device | Reviewed persistence, export scope, authentication and rollback. No production operations or recovery drill. | Release blocked |
| 2026-12-24 | B5 preservation | Local legacy data and public Render health | Live revision unknown | Windows 11 | Two HTTP 502 responses. Local snapshot passed 8/8 file hash checks after decryption. No verified Render backup or independent off-device copy. | Partial |
| 2026-12-24 | B5 signed-in follow-up | Render dashboard and GET /health | a9f6c53 | Windows 11 | Free, Singapore, local/local. Multiple starts, no disk or shell. No live inventory available through dashboard. Reverified 8 local files and second encrypted copy on same PC. Deployed ZIP may omit missing files. | Partial |
| 2026-12-24 | B5 closeout | Owner observation, APK unverified | a9f6c53 API | Host phone | Event visible, no previous photos visible. Saved event state can outlive server data. Both encrypted local archives still match the recorded SHA-256. No confirmed Render recovery. | Partial recovery |
| 2026-12-24 | B6.1 authentication | Mock Supabase Auth, no APK | c31302f + local edits | Windows 11 | Backend 33/33, mobile 35/35, TypeScript and Git whitespace checks passed. Real delivery and phone checks pending. | Local pass |
| 2026-12-24 | B6.2 Google Sign-In | Offline provider fixtures, no APK | c31302f + local edits | Windows 11 | Backend 35/35 and mobile 36/36 passed, including signed fixture verification, account collision, guest access and cancellation. TypeScript, local Android JS bundle and Git whitespace checks passed. | Local pass |
| 2026-12-24 | B6.3 renewal | Local disk, PGlite and mocked PostgREST | c31302f + local edits | Windows 11 | 36 backend and 39 mobile tests passed. TypeScript, offline staging SelfTest, Android JS export and Git whitespace checks passed. No hosted SQL or native build. | Local pass |
| 2026-12-25 | B6.4 staging sessions | Live Supabase, disposable host | Local c31302f + edits | Windows 11 | RLS and access restrictions verified. Separate Node process, concurrent rotation, replay rejection, logout and second session isolation passed. Scoped SQL cleanup after host DELETE returned 403. Final fixture counts 0/0. | Pass |
| 2026-12-25 | B6.5.6 tests 01–14 | Owner report, staging APK c7628262 | Live revision unconfirmed | Two phones | 01–07, 11 and 13 passed. 08 caught up on reopen. 09–10 gallery issues. 12 reported 22 matching rows of 28 total, status breakdown needs event filter. 14 pending. | Partial |
| 2026-12-25 | B6.5.4 staging | Local JS export only | 626af19 + local edits | Windows 11 | Lockfile installs, backend 36/36, mobile 40/40, TypeScript, EAS profile parsing and whitespace checks passed. Offline Android JS contained the staging URL and Web client ID, with no pilot URL. | Local pass |
