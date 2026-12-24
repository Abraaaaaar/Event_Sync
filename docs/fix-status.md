# Audit follow-up for c31302f

This document tracks the 40 original findings in the workspace changes. A test of the queue or a local server cannot establish how the installed Android app or production storage will behave. See [release checks](pilot-validation.md) for those steps.

| Audit IDs | Change | Remaining check or limitation |
|---|---|---|
| 01, 02, 08 | Persist exclusions in the queue, match by file or content, interrupt active work and recheck after asynchronous operations. Warn if confirmation has begun. | Automated queue tests pass. An already delivered file is not recalled. Exclusions are scoped to the retained event queue. |
| 03, 04, 06, 17 | Page through Camera, use capture time, skip uncertain timestamps and recognizable screenshots, use extension-specific types. | Tested selection and 125 synthetic items. Check actual Android album names and metadata. Imported items in Camera remain possible. |
| 05 | Common local storage root and warning. | **Open until hosting storage is durable and tested.** No cloud or data migration was performed. |
| 07, 09 | Mute and capacity errors can retry. Affected rejected records from older queues require rescanning or manual retry. | Test against the host's mute switch and real quota changes. |
| 10 | Foreground catch-up, complete scanning and startup fallback when notifications are declined. | **Open for real device verification.** Continuous execution while Android suspends the app is not guaranteed. |
| 11–15 | Stage copies before use, compare available sizes and queued fingerprints, check edits, skip known entries and restore missing copies. Unverifiable files no longer get random identities. | Recheck originals on low storage devices. Changes after a completed upload do not replace that upload. |
| 16 | Recheck network before each queued file. | A transfer already running can continue after a network switch. |
| 18, 19 | Restore queue state and watchers after a refused leave. Serialize pending leaves and retry on network, foreground and timer events. | Try offline withdrawal and reconnection on both phones. |
| 20 | Release checklist separates app builds and API deployment. | **Open until both phones receive the same new build.** |
| 21, 22 | Remove the destructive long press. Save multiple host event shortcuts. | Cannot restore shortcuts already lost. Check on-device navigation. |
| 23, 24 | Scanner uses the stated end. Warn on an observed server clock difference over two minutes. | The earlier audit confused a helper with the active API. The live code path uses a two-minute default capture tolerance, separate from upload grace. A missing server Date header prevents clock warnings. |
| 25–27, 29, 30, 32 | Stream local transfers and ZIP/ZIP64 output. Abort incomplete archives. Record success after writing. Stream R2 originals and upload a single archive. Page cloud media queries. | Local and simulated cloud tests pass. Verify R2, storage cost, large archives and concurrent load in staging. Single-upload size limits still apply. |
| 28, 31 | Stop on unreadable databases. Batch local saves and replace complete snapshots in order. | Whole-database JSON serialization remains. A single local instance still needs backups. |
| 33 | Check cloud deletion responses and report incomplete cleanup. | A warning requires follow-up. Phase A retries failed originals three times in memory. Phase B1 adds durable Supabase markers for a separate reconciliation pass. No worker is scheduled. |
| 34–38 | Bound API waits, document physical phone URLs, validate six-character codes, remove ineffective Wi-Fi retry and report filtered items and errors. | Validate real cold starts and in-app messages. |
| 39, 40 | Update README, configuration examples and release instructions. Identify historical handoffs. | Original tracked ZIPs retained for history. |
