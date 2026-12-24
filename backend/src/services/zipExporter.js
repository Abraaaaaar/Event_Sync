import yazl from 'yazl';
import { sanitizeFilename } from './storageService.js';

// Store originals without recompression. Lazy sources keep only one input open.
// Known lengths let us stream to R2 without staging the archive on the host.
export async function exportOriginals(storage, assets, key) {
  const zip = new yazl.ZipFile();
  const output = zip.outputStream;
  let active;
  let failure;
  const fail = () => {
    failure = Object.assign(new Error('An original is missing, unreadable or incomplete. No complete ZIP was produced.'), {
      statusCode: 409, code: 'EXPORT_INCOMPLETE',
    });
    output.destroy(failure);
  };
  output.on('error', () => active?.destroy());
  zip.on('error', fail);
  try {
    for (const asset of assets) {
      const folder = sanitizeFilename(asset.album_label || asset.contributor_name || 'Guest');
      const album = String(asset.guest_album_id || 'album').slice(0, 6);
      const name = folder + '_' + album + '/' + asset.id + '_' + sanitizeFilename(asset.original_filename);
      zip.addReadStreamLazy(name, { compress: false, size: Number(asset.size_bytes) }, cb => {
        storage.openOriginal(asset.storage_key).then(source => {
          if (output.destroyed) return source.destroy();
          active = source;
          source.once('error', fail);
          cb(null, source);
        }, fail);
      });
    }
    const size = await new Promise(resolve => zip.end(resolve));
    if (!(size > 0)) throw new Error('Cannot determine ZIP size.');
    const written = await storage.saveArchive(key, output, size);
    if (size !== written) throw new Error('Incomplete ZIP write.');
    return written;
  } catch (error) {
    active?.destroy();
    output.destroy();
    throw failure || error;
  }
}
