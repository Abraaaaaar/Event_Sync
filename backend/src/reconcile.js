import { loadEnvFile, getConfig } from './config.js';
import { createRepository } from './repositories/index.js';
import { createStorageService } from './services/storageService.js';
import { reconcileMedia } from './services/reconcileMedia.js';

loadEnvFile();
const config = getConfig();
if (config.databaseMode !== 'supabase' || config.storageMode !== 'r2') {
  throw new Error('Reconciliation requires a matching Supabase project and R2 bucket.');
}
const apply = process.argv.includes('--apply');
const summary = await reconcileMedia(createRepository(config), createStorageService(config), { apply });
console.log({ apply, ...summary });
if (summary.failed) process.exitCode = 1;
