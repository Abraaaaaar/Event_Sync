import { createLocalRepository } from './localRepository.js';
import { createSupabaseRepository } from './supabaseRepository.js';

export function createRepository(config) {
  if (config.databaseMode === 'supabase') {
    return createSupabaseRepository(config.supabase);
  }
  return createLocalRepository(config.localDbPath);
}
