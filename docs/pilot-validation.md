# EventSync pilot release checks

This source is based on GitHub main at c31302f. The four ZIPs under mobile are historical Phase 1 handoffs. Use the live source tree for builds. Never unpack a historical handoff over current code.

Review the [Phase B storage checks](cloud-staging.md) before provisioning staging.

## Before a deploy

1. Keep original photos on both phones. Export and independently open existing albums **before** touching the Render deployment. A redeploy can discard the current disk. Reconcile counts and open representative photos and videos.
2. Choose durable storage before relying on an event. In local mode use one backend instance, mount a persistent disk and set EVENTSYNC_DATA_DIR to its mount directory. Explicit LOCAL_DB_PATH and LOCAL_STORAGE_DIR override the common root. Back up both together. A variable alone cannot make a temporary disk durable. Do not switch an existing installation to empty paths without migrating the files.
3. Alternatively, use a staging Supabase database with migrations 001 and 002 in order and an R2 test bucket. Configure backend/.env.example values privately. Existing local records and media will not migrate automatically. Verify missing originals, withdrawal cleanup, album counts and downloaded bytes in staging. A mocked cloud test cannot establish live credentials or service limits.
4. From backend run `npm ci` before `npm test` and `npm start`. Use a unique signing secret. Set PUBLIC_API_BASE_URL to a URL reachable from both phones. Set the same origin for EXPO_PUBLIC_API_URL in the mobile build profile. The checked-in preview profile targets the pilot Render service. A phone's localhost refers to itself.
5. From mobile run `npm ci`, `npm test` and `npx tsc --noEmit --ignoreDeprecations 6.0`. Generate a fresh Android preview build from this source after choosing the target backend. Install the same build on both phones. Record the EAS build identifier, source revision, service revision and time. A backend push does not update installed APKs. The old v6 app cannot validate this release.

## Guest behavior to verify

Use disposable media and a test event on Android 11 and 17, then swap roles.

- Start with Auto-Watch off. Go Home before agreeing and resume. Check consent is still required. Enable Auto-Watch and check saved settings after restarting.
- Scan 125 eligible items. Count every original and compare bytes. Try a screenshot, a download, an old photo edited during the event and a paused photo. Check that none reaches the host. Check typical device formats, including HEIC and MP4.
- The pilot looks for the Camera album and checks DCIM/Camera when a local file path is available. Other folders, absent capture times and unsupported formats may be skipped. Imported files in Camera may still qualify. Do not assume folder membership proves camera origin. Use a separate test library with no sensitive content. Manual scans still queue matching files automatically.
- New scans use the reported capture time through the event end. The API allows two minutes of clock skew by default. Upload flush time is a separate deadline. Adjust a test phone clock and check the clock warning. Compare counts with limited media permissions.
- On upgrade, unverified pending entries from older builds are cancelled. Rescan originals before the event closes. Edited originals are skipped when a queued snapshot no longer matches. Keep originals available.
- Exclude a queued photo. Rescan and restart. Repeat during upload. A file that is already confirming can finish. Check the album whenever confirmation was uncertain. Exclusion does not remove an earlier upload.
- Pause a large transfer, resume it, switch from Wi-Fi to cellular between videos, clear temporary files, mute and unmute a participant, then fill and free event capacity. Check for duplicate files and missing items. Wi-Fi gating applies when starting each file.
- Lock the screen, use the stock camera and reopen EventSync. Check the queue catches up. Android can suspend timers and listeners. Force-stop is not continuous background execution.
- Leave offline, reconnect with the app open, then check membership on the host. Retry after a refused withdrawal. Check both devices show consistent membership and uploads. A cleanup warning requires checking the stored originals separately.

## Host and export checks

- Create two events and reopen each after restarting. Long presses must not erase a saved event.
- Check exports for albums, highlights and all originals. Verify file names, counts, bytes and archive readability with an independent ZIP reader. Remove one original in staging and confirm the export fails without advancing the previous export time.
- Measure memory, disk space and elapsed time under concurrent large uploads. Exercise a ZIP above 4 GiB in staging. ZIP64 allows large archives, but R2 export currently uses a single PUT capped conservatively at 5 GiB minus 5 MiB. Use smaller album exports when necessary. Timeouts and hosting limits still apply. The displayed export time records archive creation, not a verified host download.
- Restart the staging service and verify events, memberships, album counts and original downloads are intact. Restore an independent backup. Local JSON snapshots support only a single writer. On startup failure preserve the original database and restore a verified backup.
