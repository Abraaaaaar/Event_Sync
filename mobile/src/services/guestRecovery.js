// The watcher serializes cycles. Limit /me probes even if many photos arrive.
export function createSessionProbe(getMe, now = Date.now) {
  let token;
  let nextCheck = 0;
  return async (session, foreground, isCurrent) => {
    if (!foreground && !session.member?.uploads_muted) return session;
    if (token === session.token && now() < nextCheck) return session;
    token = session.token;
    nextCheck = now() + 30000;
    const me = await getMe(session.token);
    if (!isCurrent()) return null;
    return { ...session, member: me.member, event: me.event, guestAlbum: me.guestAlbum };
  };
}

export async function restoreAfterRefusal(session, consentGranted, engine, startSync) {
  await engine.unhaltEvent(session.event.id);
  if (consentGranted) await startSync(session);
}
