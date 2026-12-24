/**
 * EventSync Event Lifecycle & Upload Phase State Machine
 *
 * Single source of truth for computing:
 *  - effectiveEnd(event)
 *  - flushDeadline(event)
 *  - confirmDeadline(event)
 *  - computeUploadPhase(event, now) -> 'not_started' | 'open' | 'flush' | 'closed' | 'archived'
 *  - validatePresignLifecycle(...)
 *  - validateConfirmLifecycle(...)
 */

export function getEffectiveEndMs(event) {
  const endsMs = Date.parse(event.ends_at);
  if (event.ended_at) {
    const endedMs = Date.parse(event.ended_at);
    if (!Number.isNaN(endedMs)) {
      return Math.min(endsMs, endedMs);
    }
  }
  return endsMs;
}

export function getFlushDeadlineMs(event, defaultFlushMinutes = 15) {
  if (event.upload_flush_deadline) {
    const ms = Date.parse(event.upload_flush_deadline);
    if (!Number.isNaN(ms)) return ms;
  }
  const flushMinutes =
    event.upload_flush_minutes != null ? Number(event.upload_flush_minutes) : defaultFlushMinutes;
  return Date.parse(event.ends_at) + Math.max(0, flushMinutes) * 60 * 1000;
}

export function getConfirmDeadlineMs(event, defaultConfirmGraceSeconds = 300, defaultFlushMinutes = 15) {
  const flushMs = getFlushDeadlineMs(event, defaultFlushMinutes);
  const graceSeconds =
    event.confirm_grace_seconds != null ? Number(event.confirm_grace_seconds) : defaultConfirmGraceSeconds;
  return flushMs + Math.max(0, graceSeconds) * 1000;
}

function toMs(val) {
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'number') return val;
  return Date.parse(val);
}

export function computeUploadPhase(event, now = new Date(), defaultFlushMinutes = 15) {
  if (!event) return 'closed';
  if (event.status === 'archived') return 'archived';

  const nowMs = toMs(now);
  const startsMs = Date.parse(event.starts_at);
  const endsMs = Date.parse(event.ends_at);
  const flushMs = getFlushDeadlineMs(event, defaultFlushMinutes);

  if (nowMs < startsMs) return 'not_started';
  if (event.status === 'active' && nowMs <= endsMs) return 'open';
  if (nowMs <= flushMs) return 'flush';
  return 'closed';
}

export function enrichEventLifecycle(event, now = new Date(), config = {}) {
  const defaultFlush = config.defaultUploadFlushMinutes ?? 15;
  const phase = computeUploadPhase(event, now, defaultFlush);
  const effectiveEndIso = new Date(getEffectiveEndMs(event)).toISOString();
  const flushDeadlineIso = new Date(getFlushDeadlineMs(event, defaultFlush)).toISOString();
  return {
    ...event,
    effective_end: effectiveEndIso,
    upload_flush_deadline: event.upload_flush_deadline || flushDeadlineIso,
    upload_phase: phase,
  };
}

export function validatePresignLifecycle({
  event,
  member,
  capturedAt,
  now = new Date(),
  clockSkewToleranceSeconds = 120,
  defaultFlushMinutes = 15,
}) {
  if (!event) {
    return { valid: false, statusCode: 404, code: 'EVENT_NOT_FOUND', message: 'Event does not exist.' };
  }
  const nowMs = toMs(now);
  const expiresMs = Date.parse(event.expires_at);
  if (event.status === 'archived') {
    return { valid: false, statusCode: 410, code: 'EVENT_ARCHIVED', message: 'This event has been archived.' };
  }
  if (!Number.isNaN(expiresMs) && nowMs > expiresMs) {
    return { valid: false, statusCode: 403, code: 'EVENT_EXPIRED', message: 'This event has expired.' };
  }

  const phase = computeUploadPhase(event, nowMs, defaultFlushMinutes);
  if (phase === 'not_started') {
    return {
      valid: false,
      statusCode: 403,
      code: 'EVENT_NOT_STARTED',
      message: `Event has not started yet (${event.starts_at}).`,
    };
  }
  if (phase === 'closed' || phase === 'archived') {
    return {
      valid: false,
      statusCode: 403,
      code: 'EVENT_ENDED',
      message: 'This event has ended and is no longer accepting uploads.',
    };
  }

  const capturedMs = typeof capturedAt === 'string' ? Date.parse(capturedAt) : NaN;
  if (Number.isNaN(capturedMs)) {
    return {
      valid: false,
      statusCode: 400,
      code: 'INVALID_CAPTURED_AT',
      message: 'capturedAt must be a valid ISO-8601 timestamp.',
    };
  }

  const startsMs = Date.parse(event.starts_at);
  if (capturedMs < startsMs) {
    return {
      valid: false,
      statusCode: 403,
      code: 'BEFORE_EVENT_WINDOW',
      message: `Media captured before the event started (${event.starts_at}) cannot be synced.`,
    };
  }

  if (member?.capture_floor_at) {
    const floorMs = Date.parse(member.capture_floor_at);
    if (!Number.isNaN(floorMs) && capturedMs < floorMs) {
      return {
        valid: false,
        statusCode: 403,
        code: 'CAPTURED_BEFORE_REJOIN',
        message: 'Media captured while you were not in this event cannot be synced.',
      };
    }
  }

  const effEndMs = getEffectiveEndMs(event);
  const skewMs = Math.max(0, Number(clockSkewToleranceSeconds)) * 1000;
  if (capturedMs > effEndMs + skewMs) {
    return {
      valid: false,
      statusCode: 403,
      code: 'CAPTURED_AFTER_EVENT_END',
      message: 'Media captured after the event ended cannot be synced.',
    };
  }

  return { valid: true, phase };
}

export function validateConfirmLifecycle({
  event,
  asset,
  now = new Date(),
  defaultConfirmGraceSeconds = 300,
  defaultFlushMinutes = 15,
}) {
  if (!event) {
    return { valid: false, statusCode: 404, code: 'EVENT_NOT_FOUND', message: 'Event not found.' };
  }
  if (event.status === 'archived') {
    return { valid: false, statusCode: 410, code: 'EVENT_ARCHIVED', message: 'This event has been archived.' };
  }
  const nowMs = toMs(now);
  const flushMs = getFlushDeadlineMs(event, defaultFlushMinutes);
  const confirmDeadlineMs = getConfirmDeadlineMs(event, defaultConfirmGraceSeconds, defaultFlushMinutes);
  const presignedMs = Date.parse(asset.presigned_at || asset.created_at);

  if (presignedMs > flushMs || nowMs > confirmDeadlineMs) {
    return {
      valid: false,
      statusCode: 403,
      code: 'EVENT_ENDED',
      message: 'Upload confirmation window has closed for this event.',
    };
  }
  return { valid: true };
}
