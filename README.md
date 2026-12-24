# EventSync

EventSync collects original photos and videos for shared events. This Android pilot scans the Camera album after consent, using the phone’s reported capture time. It skips other albums and known screenshot names. Files imported into Camera can still qualify. Android may suspend scanning until the app reopens.

**Before testing**, see [pilot setup and release checks](docs/pilot-validation.md). The default local storage needs a persistent volume to survive host replacement. Old APKs must be rebuilt.

---

## Problem Statement

After any memorable gathering, the host faces the same fragmented mess:
- **WhatsApp & messaging groups** aggressively compress photos and videos, strip metadata, and bury media inside hundreds of chat messages.
- **Google Drive / Dropbox folders** require guests to remember to manually select and upload files days later—so 80% of guests never bother.
- **AirDrop & text messages** break across iOS/Android boundaries and scatter files across threads.

## Solution Overview

EventSync removes manual upload friction while protecting guest privacy:
1. Guests scan the event QR or enter a six-character code. They can decline and leave before activating sync.
2. **Capture choices** — Guests can pause transfers and exclude pending originals. A file being confirmed may already be shared.
3. **Storage** — Local mode streams through the API. R2 mode uploads originals directly using temporary URLs.
4. **Queue recovery** — The phone records upload progress and retries eligible items when the app runs again. Large videos wait for Wi-Fi by default.
5. Hosts can moderate albums and export originals. R2 exports use one PUT capped at 5 GiB minus 5 MiB. Use smaller album exports when needed.

---

## Candid Product Feedback: EventSync vs. Existing Alternatives

| Dimension | WhatsApp / Group Chat | Shared Google Photos Album | QR Web Uploaders (e.g., Wedibox, Kululu) | EventSync (MVP) |
| :--- | :--- | :--- | :--- | :--- |
| **Install Friction** | Zero (already installed) | Low (Google account needed) | Zero (mobile browser only) | Medium (native app install; mitigated by web-upload fallback) |
| **Media Quality** | Heavily compressed by default | High/Original (counts against user quota) | Original resolution | Original resolution (stored in host's R2 bucket) |
| **Automation** | Manual send required | Manual selection or risky partner-sharing | Manual file picker per upload | Automatic sync for active event window |
| **Cross-Platform (iOS/Android)** | Seamless | Good, but iOS users resist Google Photos | Seamless | Seamless (Expo React Native) |
| **Privacy Control** | High (manual pick) | Medium (easy to over-share) | High (manual pick) | High (strict time-window filter + 1-tap Pause + preview/exclude) |
| **Host Bulk Export** | Painful (save one-by-one) | Good (ZIP download) | Good (ZIP download) | 1-click moderated ZIP export |

**Honest Verdict:** EventSync's single biggest risk is **app-install friction**—at a casual birthday party, guests will happily scan a QR code into Safari/Chrome, whereas asking them to download an app from the App Store drops conversion sharply unless the host primes them beforehand (e.g., on wedding invitations or table cards). Where EventSync decisively beats QR web uploaders is **multi-hour events** (weddings, retreats, graduations) where guests take 50–200 shots and would never manually upload them through a flaky browser file picker. Pairing the native auto-sync app with a lightweight web-upload fallback captures both power guests and casual guests.

---

## Core User Flows

### Host Flow
1. **Create Event:** Set title, time window, storage quota, and two required privacy choices:
   - **Guest gallery access** — *Private* (guests see only their own uploads) or *Shared* (guests can browse the **Event Gallery**: every guest's album plus your Highlights). There is no default; you must pick one, and you can change it any time.
   - **After the event ends** — finish pending uploads for 0 / 15 / 30 minutes.
   - Optional: **Let guests remove their photos when they leave** (off by default).
2. **Open Event Manager:** Manage everything from one hub with four tabs:
   - **Gallery:** Every guest automatically gets a dedicated album. Captures land **only** in that guest's album — never in a shared feed by default. Inside any album, *Add to Highlights*, *Hide from guests*, or *Delete*.
   - **Members:** View all active, left, and banned guests with upload counts and live queue status. Jump to a guest's album, **Mute Uploads**, **Remove** (kick), **Ban** (blocks device from rejoining, with optional keep/hide/delete of their photos), or **Unban**.
   - **Invite:** Display the QR code and 6-character invite code, share/copy the invite, **Lock new joins**, or **Regenerate Invite Code** if a code is leaked.
   - **Settings:** Toggle guest Event Gallery access, export ZIPs (one folder per guest, or Highlights only), **End Event** (with upload grace period or hard cutoff), and **Archive Event**.

### Guest Flow
1. **Join:** Scan the QR code or enter the invite code and your name (no password). Joining twice from the same phone never creates a duplicate profile.
2. Review the event window, Auto-Watch and Wi-Fi settings. Choose **Agree & Open Event Manager** or **Decline & Leave Event**.
3. With Auto-Watch enabled, take photos in the stock camera and reopen EventSync to catch up. Manual scans also queue eligible files for upload.
4. **Browse:** View **My Album** at any time. If the host enabled sharing, also browse the **Event Gallery** (other guests' albums and Highlights).
5. **Leave Event** stops local sync. Offline requests wait for reconnection. Check with the host if removal is unconfirmed.

---

## MVP vs. Post-MVP Feature Split

| Area | MVP (Included in This Repo) | Post-MVP (Roadmap) |
| :--- | :--- | :--- |
| **Onboarding** | Host auth + anonymous guest join via QR/invite code + scoped token | Universal Links / App Clips / Instant Apps + zero-install web uploader |
| **Capture & Sync** | Camera album scans, persistent queue, content deduplication, exponential backoff | Native iOS `BGProcessingTask` & Android `WorkManager` background daemon + tus resumable chunking for >100MB 4K clips |
| **Storage & Media** | Direct-to-R2 AWS SigV4 presigned PUT URLs, MIME/size/quota enforcement, thumbnail metadata | Cloudflare Worker / sharp async thumbnail & HLS video transcoding pipeline |
| **Host Tools** | **Event Manager** hub (Gallery with per-guest albums & Highlights, Members list with Ban/Unban/Mute/Remove, Invite with QR/lock/rotate, Settings with gallery visibility toggle, End Event, Archive & per-album ZIP export) | AI blur/duplicate grouping, facial clustering, guest-facing highlight reel |
| **Lifecycle & Billing** | Event expiry timestamps, per-event byte quotas | Stripe per-event storage tiers, cold archival to R2 Infrequent Access, automated deletion cron |

---

## System Architecture

### Chosen Tech Stack & Justification
- **Mobile App — React Native (Expo + TypeScript):** Enables a single codebase across iOS and Android with mature first-party modules (`expo-camera`, `expo-media-library`, `expo-file-system`, `expo-crypto`, `expo-network`) and fast OTA/dev-client iteration.
- The Node backend issues EventSync sessions and can store metadata in Supabase PostgreSQL. Host email ownership verification is still pending.
- **Cloud Object Storage — Cloudflare R2 (S3-Compatible):** Eliminates egress fees (critical when hosts bulk-download gigabytes of 4K event videos) while supporting standard AWS SigV4 presigned upload and download URLs.

### High-Level Architecture Diagram

```mermaid
flowchart LR
    subgraph Mobile["Mobile App (Expo React Native)"]
        G["Guest Mode\n(QR Join, Camera, Watcher)"]
        Q["Persistent Upload Queue\n(AsyncStorage + SHA-256 + Backoff)"]
        H["Host Mode\n(Create Event, QR, Gallery, Export)"]
        G --> Q
    end

    subgraph Backend["EventSync API (Node.js / Edge Functions)"]
        API["REST API\n/events, /join, /media/presign,\n/media/confirm, /export"]
        SIG["AWS SigV4 Presigner\n(Zero-Proxy Direct Upload)"]
        ZIP["Streaming ZIP Exporter"]
        API --> SIG
        API --> ZIP
    end

    subgraph Data["Cloud Infrastructure"]
        DB[("Supabase PostgreSQL\nHosts, Events, Participants,\nMediaAssets, UploadStatus")]
        R2[("Cloudflare R2 Bucket\n/events/{eventId}/originals\n/events/{eventId}/thumbnails\n/events/{eventId}/exports")]
    end

    H <-->|"HTTPS + Host JWT"| API
    G <-->|"HTTPS + Guest Token"| API
    Q -->|"1. Request Presigned URL"| API
    Q -->|"2. Direct PUT (Original File)"| R2
    Q -->|"3. Confirm Upload + Metadata"| API
    API <--> DB
    ZIP <--> R2
    H -->|"Download ZIP / Thumbnails"| R2
```

---

## Design considerations and possible future improvements

The following ideas include features outside the Android pilot. See [pilot validation](docs/pilot-validation.md) for current behavior.

1. **App-Install Friction (UX)**
   - *Why it is a challenge:* Guests at live social events rarely want to pause the moment to download an app, create an account, and verify an email address.
   - *Easy way to overcome it:* Use zero-password QR/deep-link onboarding that issues an instant scoped guest token in two taps, paired with a lightweight web-upload fallback link on the same QR landing page.

2. **Accidental Personal Photo Uploads (Privacy)**
   - *Why it is a challenge:* Granting blanket camera-roll access risks syncing private screenshots, IDs, or personal photos taken outside the event.
   - Check capture time and Camera album membership. Guests can pause sync or exclude pending files. There is no guaranteed review delay.

3. **iOS & Android Background Execution Limits (OS)**
   - *Why it is a challenge:* Both iOS and Android aggressively suspend or kill background network tasks after a few seconds to preserve battery life, interrupting multi-megabyte uploads.
   - *Easy way to overcome it:* Persist every pending upload in a local queue with status tracking and exponential backoff so interrupted transfers resume automatically whenever the app wakes or regains connectivity, using chunked/multipart uploads for large clips.

4. **4K Video File Sizes & Cellular Data Caps (Bandwidth)**
   - *Why it is a challenge:* A single 60-second 4K60 video can exceed 400 MB, quickly draining guests' mobile data plans and stalling venue cell towers.
   - *Easy way to overcome it:* Default to a "Wi-Fi Only" rule for videos above a configurable size threshold (with an explicit cellular override toggle) while uploading lightweight thumbnails first for fast host gallery browsing.

5. **Duplicate Uploads & Flaky Venue Wi-Fi (Technical)**
   - *Why it is a challenge:* Retrying failed uploads on congested venue networks or re-scanning the camera roll can easily produce duplicate files and wasted bandwidth.
   - *Easy way to overcome it:* Compute a local SHA-256 content hash before requesting a presigned URL and enforce a unique `(event_id, sha256_hash)` constraint in the database so duplicates are skipped idempotently.

6. **Backend Server Bottlenecks (Technical)**
   - *Why it is a challenge:* Proxying hundreds of concurrent high-resolution guest uploads through an application server exhausts memory, bandwidth, and serverless timeout limits.
   - *Easy way to overcome it:* Issue short-lived S3/R2 presigned `PUT` URLs so mobile clients stream binary payloads directly to object storage while the backend only handles lightweight JSON metadata.

7. **Cloud Storage & Egress Cost Spikes (Cost)**
   - *Why it is a challenge:* Storing uncompressed 4K footage indefinitely and serving repeated bulk downloads on traditional cloud storage (like AWS S3) generates unpredictable egress bills.
   - *Easy way to overcome it:* Store media on Cloudflare R2 (zero egress fees), enforce per-event byte quotas before presigning, validate allowed MIME types/sizes, and auto-expire/archive event buckets after a configurable retention period (e.g., 30 days).

8. **Abuse, Unauthorized Access & Unwanted Content (Security & Moderation)**
   - *Why it is a challenge:* Anyone who intercepts a venue QR code could attempt to flood an event bucket with spam, oversized files, or inappropriate images.
   - *Easy way to overcome it:* Scope guest tokens strictly to a single event and active time window, enforce per-guest rate limits and file-type validation on presign, and give the host instant delete/hide moderation controls.

9. **Event Lifecycle & Late Uploads (Consistency)**
   - *Why it is a challenge:* Guests' phones hold offline queues, so uploads can arrive after the host considers the event over, or after a guest has left.
   - *Easy way to overcome it:* A server-computed `uploadPhase` (`open → flush → closed → archived`) governs every presign/confirm. Captures taken before the end may flush during a host-chosen grace period; anything later is rejected with a terminal `EVENT_ENDED` code. Leaving or being banned bumps a per-member `session_version`, revoking tokens instantly and cancelling in-flight uploads.

10. **Gallery Clutter & Guest Privacy (UX & Security)**
    - *Why it is a challenge:* Dumping hundreds of raw captures from every guest into one shared feed is noisy and exposes guests' shots to each other.
    - *Easy way to overcome it:* Each guest gets an isolated **Guest Album** (enforced by a composite foreign key), and the gallery is browsed album by album, never as one flat feed. Whether guests can see the **Event Gallery** (all albums + Highlights) is a single per-event host toggle (`allow_guest_view_main_gallery`) enforced by the API, a DB policy function, and the UI. Hidden items never reach other guests.

---

## Cloud staging

Read the [Phase B staging guide](docs/cloud-staging.md) before configuring cloud services. Production and Render now require explicit storage modes and reject local persistence unless explicitly acknowledged. The revised migrations target a fresh database.

## Storage cleanup

If physical deletion fails, the API reports incomplete removal and retries after 5, 30 and 120 seconds between attempts. Immediate retries run in memory. Supabase also retains a cleanup marker for a separately run reconciliation pass. After a restart or repeated failure, reconcile deleted and withdrawn records with stored objects.

## Repository Structure

```text
eventsync/
├── README.md                                 # Project overview, architecture, and runbook
├── .env.example                              # Root environment template
├── docs/
│   └── architecture-and-storage.md           # Schema details, R2 bucket layout, lifecycle rules
├── backend/
│   ├── package.json                          # Backend scripts (start, test)
│   ├── .env.example                          # Backend environment variables
│   ├── supabase/
│   │   └── migrations/
│   │       ├── 002_lifecycle_privacy_albums.sql
│   │       └── 001_initial_schema.sql        # PostgreSQL schema, indexes, RLS policies
│   ├── src/
│   │   ├── config.js                         # Environment config & defaults
│   │   ├── server.js                         # HTTP server entrypoint
│   │   ├── app.js                            # Router & request handler
│   │   ├── services/
│   │   │   ├── authService.js                # HMAC-SHA256 host & scoped guest tokens
│   │   │   ├── eventWindow.js                # Active event window & quota validation
│   │   │   ├── storageService.js             # Cloudflare R2 AWS SigV4 presigner + local storage
│   │   │   └── zipExporter.js                # Streaming ZIP/ZIP64 export via yazl
│   │   └── repositories/
│   │       ├── index.js                      # Repository factory (local vs Supabase)
│   │       ├── localRepository.js            # Zero-setup local JSON/in-memory store
│   │       └── supabaseRepository.js         # Supabase PostgREST adapter
│   └── tests/
│       └── backend.test.js                   # Unit & integration tests (node --test)
└── mobile/
    ├── package.json                          # Expo React Native dependencies & scripts
    ├── app.json                              # Expo app manifest & permissions
    ├── tsconfig.json                         # TypeScript config
    ├── .env.example                          # Mobile environment variables
    ├── App.tsx                               # Mobile app root entrypoint
    ├── src/
    │   ├── types/index.ts                    # Domain interfaces
    │   ├── services/
    │   │   ├── api.ts                        # Backend REST client
    │   │   ├── syncEngine.js                 # Resilient persistent queue, dedupe, backoff
    │   │   ├── syncEngine.d.ts               # TypeScript declarations for syncEngine
    │   │   └── mediaWatcher.ts               # Time-windowed Expo MediaLibrary watcher
    │   ├── navigation/
    │   │   └── AppNavigator.tsx              # Role select + Host & Guest navigation
    │   └── screens/
    │       ├── host/
    │       │   ├── HostCreateEventScreen.tsx
    │       │   ├── HostEventManagerScreen.tsx
    │       │   ├── HostQrShareScreen.tsx
    │       │   └── HostGalleryScreen.tsx
    │       └── guest/
    │           ├── GuestJoinScreen.tsx
    │           ├── GuestConsentSettingsScreen.tsx
    │           ├── GuestEventHomeScreen.tsx
    │           └── GuestUploadQueueScreen.tsx
    └── tests/
        └── syncEngine.test.js                # Sync queue, dedupe & backoff unit tests
```

---

## Local Setup, Testing & Pilot Runbook

The four ZIPs in mobile are historical Phase 1 handoffs. Use mobile/src for development. Run each command block from the repository root.

### Prerequisites
- **Node.js 18+** (includes built-in `fetch`, `node:crypto`, and `node:test`)
- A standalone Android build for native media and notification tests.
- *(Optional for production)* A **Supabase** project and a **Cloudflare R2** bucket

### 1. Configure Environment Variables
```bash
cp -n backend/.env.example backend/.env
cp -n mobile/.env.example mobile/.env
```
By default, `DATABASE_MODE=local` and `STORAGE_MODE=local` allow you to run the entire backend, upload pipeline, ZIP export, and test suite locally with **zero external credentials**. For cloud staging, validate both migrations in order and an R2 test bucket. Switching modes does not copy existing media or metadata.

### 2. Run All Automated Tests (Backend + Mobile Sync Engine)
```bash
# Backend unit & integration tests (event window, SigV4 presigning, full HTTP API + ZIP export)
(cd backend && npm ci && npm test)

# Mobile resilient upload queue, deduplication & exponential backoff tests
(cd mobile && npm ci && npm test && npx tsc --noEmit --ignoreDeprecations 6.0)
git diff --check
```

### 3. Start the Backend Server Locally
```bash
cd backend
npm ci
npm start
# Server listens on http://localhost:4000
# Health check: curl http://localhost:4000/health
```

### 4. Run the Mobile App (Expo)
```bash
cd mobile
npm ci
# Set EXPO_PUBLIC_API_URL in mobile/.env to your machine's LAN IP (e.g., http://192.168.1.50:4000)
npx expo start
```
Use a standalone Android preview APK for physical testing of the media library and notification actions. Expo Go is insufficient for release validation.

### 5. Pilot-Testing Checklist (End-to-End)
1. **Create Event (Host device):** Open Host Mode, create an event whose window starts 5 minutes ago and ends in 2 hours, and display the generated QR code.
2. **Join Event (Guest device):** Open Guest Mode, scan the QR code (or enter the 6-character code), confirm the time window, and leave **Wi-Fi Only for Videos** enabled.
3. **Verify Privacy & Capture:** Take 2 photos in the Android camera during the event window; confirm they appear in the Upload Queue, hash cleanly, and sync to the Host Gallery.
4. **Test Offline Resilience:** Enable Airplane Mode on the Guest device, capture 2 more photos, verify they queue locally, restart the app to confirm persistence, then disable Airplane Mode and verify automatic retry with backoff completes the uploads.
5. **Moderate & Export (Host device):** Delete 1 test photo in the Host Gallery, tap **Export All (ZIP)**, and verify the downloaded ZIP contains only the remaining approved originals.
