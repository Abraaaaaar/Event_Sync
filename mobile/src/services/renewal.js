// Serialize credential changes, including logout racing an in-flight rotation.
export function createRenewal(store, origin, renew, revoke, expired, clock = Date.now) {
  const key = 'eventsync.host.v1.' + origin.replace(/[^a-zA-Z0-9.-]/g, '_');
  let current;
  let handle;
  let queue = Promise.resolve();
  function serial(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }
  async function save(session, initial) {
    const { refreshToken, ...profile } = session;
    if (!refreshToken?.startsWith('hr_') || !profile.token?.startsWith('hs_') ||
        !Number.isFinite(profile.refreshExpiresAt)) throw new Error('Incompatible host API');
    try {
      await store.setItemAsync(key, JSON.stringify({ origin, refreshToken }));
    } catch (error) {
      await revoke(refreshToken).catch(() => {});
      throw error;
    }
    if (initial) handle = profile.token;
    current = session;
    return profile;
  }
  async function rotate(token, initial) {
    try {
      return await save(await renew(token), initial);
    } catch (error) {
      if (error.status === 401) {
        current = undefined;
        expired(handle);
        handle = undefined;
        await store.deleteItemAsync(key);
        if (initial) return null;
      }
      throw error;
    }
  }
  return {
    login: session => serial(() => save(session, true)),
    restore: () => serial(async () => {
      if (current) {
        const { refreshToken, ...profile } = current;
        return { ...profile, token: handle };
      }
      const raw = await store.getItemAsync(key);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      if (saved.origin !== origin) return null;
      return rotate(saved.refreshToken, true);
    }),
    access: (id, rejected) => serial(async () => {
      if (!current || handle !== id) throw new Error('Sign in again.');
      if (current.token === rejected || current.expiresAt <= clock() + 5000)
        await rotate(current.refreshToken, false);
      return current.token;
    }),
    logout: () => serial(async () => {
      const token = current?.refreshToken;
      current = undefined;
      handle = undefined;
      try {
        await store.deleteItemAsync(key);
      } finally {
        if (token) await revoke(token);
      }
    }),
  };
}
