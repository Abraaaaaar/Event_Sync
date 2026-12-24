# EventSync Architecture & Storage Specification

## 1. Storage Bucket Structure (Cloudflare R2 / S3-Compatible)

All event media lives in a single private R2 bucket (`eventsync-media`) partitioned by `event_id` so lifecycle rules, quota audits, and bulk exports are cleanly isolated.

```text
eventsync-media/
└── events/
    └── {event_id}/
        ├── originals/
        │   └── {media_id}_{sanitized_filename}   # Full-resolution photo/video (direct PUT via presigned URL)
        ├── thumbnails/
        │   └── {media_id}_thumb.webp             # Lightweight 400px gallery preview
        └── exports/
            └── {event_id}_{timestamp}.zip        # Generated bulk export archive (24h TTL)
```

### Bucket Security & Lifecycle Policies
- **No Public Bucket Access:** Bucket public listing and anonymous reads are disabled. Clients only interact with R2 via short-lived AWS SigV4 presigned `PUT` (5 min TTL) and `GET` (15 min TTL) URLs.
- **Allowed Content Types:**
  - Images: `image/jpeg`, `image/png`, `image/heic`, `image/heif`, `image/webp`
  - Videos: `video/mp4`, `video/quicktime`, `video/hevc`, `video/webm`
- **File Size Limits:**
  - Single photo max: `25 MB`
  - Single video max: `500 MB`
  - Default per-event storage quota: `5 GB` (configurable per event)
- **Automated Expiration & Archival:**
  - `exports/` prefix: Cloudflare R2 Object Lifecycle Rule deletes ZIP archives automatically after **24 hours**.
  - Event archival: A scheduled daily worker marks events past `expires_at` (default: `ends_at + 30 days`) as `archived` and purges or transitions `events/{event_id}/` objects to cold storage.

## 2. Authentication & Token Model

EventSync issues its own signed tokens. Verified host authentication remains pending. See the [cloud staging guide](cloud-staging.md) for current storage requirements.
- **Host Token (`role: "host"`):** Contains `sub` (host ID) and `email`. Authorizes creating events, viewing the full host gallery, moderating/deleting media, and triggering bulk ZIP exports.
- **Guest Token (`role: "guest"`):** Scoped strictly to `{ sub: participant_id, eventId, role: "guest" }`. Authorizes requesting presigned upload URLs and confirming uploads **only** for that `eventId` while the event is active.

## 3. Event Window Validation Rules

To prevent accidental uploads of personal photos taken before or after the event:
1. The backend validates `captured_at` on `POST /media/presign`:
   - `event.starts_at - grace_before_ms <= captured_at <= event.ends_at + grace_after_ms` (default grace: `0 ms` before, `15 min` after for clock skew, configurable via `EVENT_WINDOW_GRACE_MINUTES`).
2. Uploads are rejected with `403 EVENT_WINDOW_CLOSED` if the current server time is past `event.expires_at` or if the event status is `archived`.
3. Duplicate files (matching `event_id` + `sha256_hash` with `upload_status = 'completed'`) return `200 { duplicate: true, asset }` without issuing a new presigned URL or double-counting quota.
