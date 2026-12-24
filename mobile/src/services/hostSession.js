export function hostBookmark(session) {
  return { host: session.host, token: '', expiresAt: 0, refreshExpiresAt: 0 };
}

export function canManage(active, bookmark) {
  return Boolean(active?.token && (active.refreshExpiresAt ?? active.expiresAt) > Date.now() && active.host.id &&
    active.host.id === bookmark?.host?.id);
}

export async function googleHostSession(sdk, webClientId, exchange) {
  sdk.configure({ webClientId, offlineAccess: false });
  await sdk.hasPlayServices({ showPlayServicesUpdateDialog: true });
  const result = await sdk.signIn();
  if (result.type !== 'success') return null;
  try {
    if (!result.data.idToken) throw new Error('Missing ID token');
    return await exchange(result.data.idToken);
  } finally {
    await sdk.signOut().catch(() => {});
  }
}
