import { createLocalRepository } from './localRepository.js';
import { createSupabaseRepository } from './supabaseRepository.js';

export function createRepository(config) {
  if (config.databaseMode === 'supabase') {
    return createSupabaseRepository(config.supabase);
  }
  if (config.databaseMode !== 'local') throw new Error('Invalid database mode');
  return createLocalRepository(config.localDbPath);
}
