export function isClosedEvent(event, now) {
  if (event.status === 'archived' || event.status === 'ended' ||
      ['closed', 'flush', 'archived'].includes(event.upload_phase)) return true;
  const end = Date.parse(event.effective_end || event.ended_at || event.ends_at);
  return Number.isFinite(end) && now >= end;
}
