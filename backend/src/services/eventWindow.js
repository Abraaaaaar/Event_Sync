/**
 * Core domain validation for event time windows, MIME types, file sizes, and quotas.
 */

export function validateEventWindow({ event, capturedAt, now = new Date(), graceMinutes = 15 }) {
  if (!event) {
    return { valid: false, code: 'EVENT_NOT_FOUND', message: 'Event does not exist.' };
  }
  if (event.status === 'archived') {
    return { valid: false, code: 'EVENT_ARCHIVED', message: 'This event has been archived and no longer accepts uploads.' };
  }

  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const startsMs = Date.parse(event.starts_at);
  const endsMs = Date.parse(event.ends_at);
  const expiresMs = Date.parse(event.expires_at);
  const capturedMs = typeof capturedAt === 'string' ? Date.parse(capturedAt) : NaN;

  if (Number.isNaN(capturedMs)) {
    return { valid: false, code: 'INVALID_CAPTURED_AT', message: 'captured_at must be a valid ISO-8601 timestamp.' };
  }
  if (nowMs > expiresMs) {
    return { valid: false, code: 'EVENT_EXPIRED', message: 'This event has expired.' };
  }

  const graceMs = Math.max(0, Number(graceMinutes)) * 60 * 1000;
  if (capturedMs < startsMs) {
    return {
      valid: false,
      code: 'BEFORE_EVENT_WINDOW',
      message: `Media captured before the event started (${event.starts_at}) cannot be synced.`,
    };
  }
  if (capturedMs > endsMs + graceMs) {
    return {
      valid: false,
      code: 'AFTER_EVENT_WINDOW',
      message: `Media captured after the event window closed (${event.ends_at}) cannot be synced.`,
    };
  }

  return { valid: true };
}

export function validateMediaUploadConstraints({ event, mimeType, sizeBytes, config }) {
  const normalizedMime = String(mimeType || '').toLowerCase().trim();
  const isImage = config.allowedImageMimes.has(normalizedMime);
  const isVideo = config.allowedVideoMimes.has(normalizedMime);

  if (!isImage && !isVideo) {
    return {
      valid: false,
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: `Unsupported MIME type "${normalizedMime}". Only standard image and video formats are allowed.`,
    };
  }

  const bytes = Number(sizeBytes);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return {
      valid: false,
      code: 'INVALID_FILE_SIZE',
      message: 'size_bytes must be a positive number.',
    };
  }

  const maxAllowed = isVideo ? config.maxVideoBytes : config.maxImageBytes;
  if (bytes > maxAllowed) {
    return {
      valid: false,
      code: 'FILE_TOO_LARGE',
      message: `File exceeds the maximum allowed size of ${Math.round(maxAllowed / (1024 * 1024))} MB.`,
    };
  }

  const used = Number(event.used_storage_bytes || 0);
  const quota = Number(event.max_storage_bytes || config.defaultEventQuotaBytes);
  if (used + bytes > quota) {
    return {
      valid: false,
      code: 'EVENT_QUOTA_EXCEEDED',
      message: 'Uploading this file would exceed the event storage quota.',
    };
  }

  return { valid: true, mediaKind: isVideo ? 'video' : 'image' };
}
