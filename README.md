# EventSync

**Automatic, full-resolution event photo & video collection—zero chasing, zero compression, zero personal-library leaks.**

EventSync is a lightweight mobile app for weddings, birthdays, graduations, and group gatherings. A host creates a time-boxed event and shares a QR code or invite link. Guests join in two taps with no password, opt into the active event window, and every photo or video they capture during that window syncs automatically in the background to a centralized cloud repository—where the host can browse, moderate, and bulk-export originals in one click.

---

## Problem Statement

After any memorable gathering, the host faces the same fragmented mess:
- **WhatsApp & messaging groups** aggressively compress photos and videos, strip metadata, and bury media inside hundreds of chat messages.
- **Google Drive / Dropbox folders** require guests to remember to manually select and upload files days later—so 80% of guests never bother.
- **AirDrop & text messages** break across iOS/Android boundaries and scatter files across threads.

## Solution Overview

EventSync removes manual upload friction while protecting guest privacy:
1. **Instant Guest Onboarding:** Guests scan a QR code or tap a deep link, optionally enter a display name, and receive a scoped guest session token—no account creation or password required.
2. **Time-Windowed Privacy Boundary:** Only media captured *inside* the event's active `starts_at`–`ends_at` window (or via the in-app camera) is queued for sync, backed by a 1-tap **Pause Sync** toggle and per-item exclude controls.
3. **Direct-to-Cloud Originals:** Files upload directly from the guest's phone to Cloudflare R2 using short-lived AWS SigV4 presigned URLs, bypassing the API server and preserving full original resolution.
4. **Resilient Background Queue:** A persistent local upload queue tracks SHA-256 content hashes (preventing duplicates), respects a **Wi-Fi Only for Large Videos** default, and retries automatically with exponential backoff across offline periods and app restarts.
5. **Host Moderation & One-Click Export:** The host views a live gallery with lightweight thumbnails, hides or deletes unwanted shots, and exports all approved originals as a single ZIP archive.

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
1. **Authenticate & Create Event:** Host signs in (Supabase Auth), sets event title, start/end time window, storage quota, and auto-expiry policy, and receives a unique invite code + QR payload.
2. **Distribute Invite:** Host displays the QR code at the venue or shares the deep link via SMS/WhatsApp/printouts.
3. **Monitor Live Gallery:** As guests capture media, thumbnails appear in the host's live gallery with contributor names, timestamps, and upload status.
4. **Moderate Media:** Host removes blurry, duplicate, or off-topic items before sharing or downloading.
5. **Bulk Export:** Host triggers `POST /events/:id/export` to package all approved originals into a single downloadable ZIP archive.

### Guest Flow
1. **Instant Join:** Guest scans the event QR code or enters the 6-character invite code and an optional display name (no password).
2. **Consent & Sync Settings:** Guest reviews the exact event time window, chooses **In-App Camera** or **Auto-Watch Camera Roll (window-filtered)**, confirms **Wi-Fi Only for Large Videos** (ON by default), and sees the persistent **Pause Sync** toggle.
3. **Capture Naturally:** Guest shoots photos/videos during the event; eligible items are hashed locally and added to the persistent upload queue.
4. **Track or Exclude:** Guest can inspect the Upload Queue screen to exclude any shot before upload, pause/resume sync, or manually retry failed items.

---

## MVP vs. Post-MVP Feature Split

| Area | MVP (Included in This Repo) | Post-MVP (Roadmap) |
| :--- | :--- | :--- |
| **Onboarding** | Host auth + anonymous guest join via QR/invite code + scoped token | Universal Links / App Clips / Instant Apps + zero-install web uploader |
| **Capture & Sync** | Time-windowed media watcher, in-app camera, persistent queue, SHA-256 dedupe, exponential backoff | Native iOS `BGProcessingTask` & Android `WorkManager` background daemon + tus resumable chunking for >100MB 4K clips |
| **Storage & Media** | Direct-to-R2 AWS SigV4 presigned PUT URLs, MIME/size/quota enforcement, thumbnail metadata | Cloudflare Worker / sharp async thumbnail & HLS video transcoding pipeline |
| **Host Tools** | Live gallery, delete/moderate media, 1-click ZIP export | AI blur/duplicate grouping, facial clustering, guest-facing shared highlight reel |
| **Lifecycle & Billing** | Event expiry timestamps, per-event byte quotas | Stripe per-event storage tiers, cold archival to R2 Infrequent Access, automated deletion cron |

---

## System Architecture

### Chosen Tech Stack & Justification
- **Mobile App — React Native (Expo + TypeScript):** Enables a single codebase across iOS and Android with mature first-party modules (`expo-camera`, `expo-media-library`, `expo-barcode-scanner`, `expo-file-system`, `expo-crypto`, `expo-network`) and fast OTA/dev-client iteration.
- **Backend & Auth — Supabase (PostgreSQL + Auth) + Node.js API:** Provides relational integrity for events, participants, and upload state machines, Row-Level Security (RLS), and fast email/magic-link host auth alongside lightweight scoped guest JWTs.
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

## Real-World Challenges & Pragmatic Solutions

1. **App-Install Friction (UX)**
   - *Why it is a challenge:* Guests at live social events rarely want to pause the moment to download an app, create an account, and verify an email address.
   - *Easy way to overcome it:* Use zero-password QR/deep-link onboarding that issues an instant scoped guest token in two taps, paired with a lightweight web-upload fallback link on the same QR landing page.

2. **Accidental Personal Photo Uploads (Privacy)**
   - *Why it is a challenge:* Granting blanket camera-roll access risks syncing private screenshots, IDs, or personal photos taken outside the event.
   - *Easy way to overcome it:* Strictly filter media to timestamps inside the active event window (or shots taken via the in-app camera), and provide a 1-tap "Pause Sync" toggle plus a short pre-upload review/exclude queue.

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

---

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
│   │       └── 001_initial_schema.sql        # PostgreSQL schema, indexes, RLS policies
│   ├── src/
│   │   ├── config.js                         # Environment config & defaults
│   │   ├── server.js                         # HTTP server entrypoint
│   │   ├── app.js                            # Router & request handler
│   │   ├── services/
│   │   │   ├── authService.js                # HMAC-SHA256 host & scoped guest tokens
│   │   │   ├── eventWindow.js                # Active event window & quota validation
│   │   │   ├── storageService.js             # Cloudflare R2 AWS SigV4 presigner + local storage
│   │   │   └── zipExporter.js                # Pure-Node ZIP archive generator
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
    │       │   ├── HostQrShareScreen.tsx
    │       │   └── HostGalleryScreen.tsx
    │       └── guest/
    │           ├── GuestJoinScreen.tsx
    │           ├── GuestConsentSettingsScreen.tsx
    │           ├── GuestCaptureScreen.tsx
    │           └── GuestUploadQueueScreen.tsx
    └── tests/
        └── syncEngine.test.js                # Sync queue, dedupe & backoff unit tests
```

---

## Local Setup, Testing & Pilot Runbook

*(Full local runbook and verification commands are kept in sync with Phase 6 below.)*

### Prerequisites
- **Node.js 18+** (includes built-in `fetch`, `node:crypto`, and `node:test`)
- **Expo CLI / Expo Go** (for running the mobile app on a physical phone during pilot tests)
- *(Optional for production)* A **Supabase** project and a **Cloudflare R2** bucket

### 1. Configure Environment Variables
```bash
cp backend/.env.example backend/.env
cp mobile/.env.example mobile/.env
```
By default, `DATABASE_MODE=local` and `STORAGE_MODE=local` allow you to run the entire backend, upload pipeline, ZIP export, and test suite locally with **zero external credentials**. Switch to `DATABASE_MODE=supabase` and `STORAGE_MODE=r2` when deploying.

### 2. Run All Automated Tests (Backend + Mobile Sync Engine)
```bash
# Backend unit & integration tests (event window, SigV4 presigning, full HTTP API + ZIP export)
cd backend && npm test

# Mobile resilient upload queue, deduplication & exponential backoff tests
cd ../mobile && npm test
```

### 3. Start the Backend Server Locally
```bash
cd backend
npm start
# Server listens on http://localhost:4000
# Health check: curl http://localhost:4000/health
```

### 4. Run the Mobile App (Expo)
```bash
cd mobile
npm install
# Set EXPO_PUBLIC_API_URL in mobile/.env to your machine's LAN IP (e.g., http://192.168.1.50:4000)
npx expo start
```
Scan the Expo QR code with **Expo Go** on iOS or Android to pilot-test the Host and Guest flows on physical devices.

### 5. Pilot-Testing Checklist (End-to-End)
1. **Create Event (Host device):** Open Host Mode, create an event whose window starts 5 minutes ago and ends in 2 hours, and display the generated QR code.
2. **Join Event (Guest device):** Open Guest Mode, scan the QR code (or enter the 6-character code), confirm the time window, and leave **Wi-Fi Only for Videos** enabled.
3. **Verify Privacy & Capture:** Take 2 photos in-app (or in the native camera during the window); confirm they appear in the Upload Queue, hash cleanly, and sync to the Host Gallery.
4. **Test Offline Resilience:** Enable Airplane Mode on the Guest device, capture 2 more photos, verify they queue locally, restart the app to confirm persistence, then disable Airplane Mode and verify automatic retry with backoff completes the uploads.
5. **Moderate & Export (Host device):** Delete 1 test photo in the Host Gallery, tap **Export All (ZIP)**, and verify the downloaded ZIP contains only the remaining approved originals.
