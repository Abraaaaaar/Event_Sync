// Run separately from the web server. Only tombstones produced by the DB trigger qualify.
export async function reconcileMedia(repository, storage, { apply = false, now = new Date() } = {}) {
  const rows = await repository.dueRemovals(now);
  const summary = { due: rows.length, removed: 0, failed: 0 };
  for (const row of rows) {
    const prefix = 'events/' + row.event_id + '/originals/' + row.id + '_';
    if (!row.storage_key?.startsWith(prefix) || /[/\\]/.test(row.storage_key.slice(prefix.length))) {
      summary.failed++;
      continue;
    }
    if (!apply) continue;
    try {
      // Recheck immediately before deletion. A restored record must never be swept.
      const current = await repository.getMediaAssetById(row.id);
      if (current?.storage_key !== row.storage_key || current.cleanup_due_at !== row.cleanup_due_at ||
          !(Date.parse(current.cleanup_due_at) <= now.getTime()) ||
          !(['deleted', 'withdrawn'].includes(current.moderation_status) ||
            ['cancelled', 'deleted'].includes(current.upload_status))) {
        summary.failed++;
        continue;
      }
      await storage.deleteObject(row.storage_key);
      await repository.markRemoved(row);
      summary.removed++;
    } catch {
      // The marker survives both failed deletes and failed acknowledgements.
      summary.failed++;
    }
  }
  return summary;
}
