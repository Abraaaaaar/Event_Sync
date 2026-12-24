const formats = new Map(Object.entries({
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic',
  heif: 'image/heif', webp: 'image/webp', mp4: 'video/mp4',
  mov: 'video/quicktime', webm: 'video/webm', hevc: 'video/hevc',
}));

// Only called for the Camera album. Never substitute modification time for capture time.
export function cameraCandidate(asset, start, end) {
  const ms = asset.creationTime < 1e12 ? asset.creationTime * 1000 : asset.creationTime;
  if (!(ms > 0 && ms >= start && ms <= end)) return null;
  if (/screen[ _-]?(shot|record)/i.test(asset.filename)) return null;
  const ext = asset.filename.split('.').pop().toLowerCase();
  const mime = formats.get(ext);
  if (!mime || !mime.startsWith(asset.mediaType === 'video' ? 'video/' : 'image/')) return null;
  return { ext, mime, ms };
}

export async function* cameraPages(readPage) {
  let cursor;
  const seen = new Set();
  while (true) {
    const page = await readPage(cursor);
    yield page.assets;
    if (!page.hasNextPage) return;
    if (!page.endCursor || seen.has(page.endCursor)) throw new Error('Incomplete scan. Try Sync Roll again.');
    cursor = page.endCursor;
    seen.add(cursor);
  }
}
