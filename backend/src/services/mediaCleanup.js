// Retry only keys returned by completed deletion/withdrawal operations.
// The store treats already absent objects as successfully removed.
export function createMediaCleanup(storage, schedule = setTimeout, report = console.error) {
  const pending = new Set();
  const delays = [5000, 30000, 120000];

  function retry(key, index) {
    schedule(async () => {
      try {
        await storage.deleteObject(key);
        pending.delete(key);
      } catch {
        if (index + 1 < delays.length) return retry(key, index + 1);
        pending.delete(key);
        report('Media deletion retries exhausted. Reconcile storage with removed records.');
      }
    }, delays[index]).unref?.();
  }

  return async function removeCopies(keys = []) {
    let failed = 0;
    for (const key of new Set(keys)) {
      try {
        await storage.deleteObject(key);
      } catch {
        failed++;
        if (!pending.has(key)) {
          pending.add(key);
          retry(key, 0);
        }
      }
    }
    if (failed) report('Media cleanup incomplete. Failed objects:', failed);
    return failed;
  };
}
