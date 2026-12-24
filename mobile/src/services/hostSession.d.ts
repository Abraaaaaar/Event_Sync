import type { HostSession } from '../types';
export function hostBookmark(session: HostSession): HostSession;
export function canManage(active: HostSession | null, bookmark: HostSession | null): boolean;
export function googleHostSession(
  sdk: typeof import('@react-native-google-signin/google-signin').GoogleSignin,
  webClientId: string,
  exchange: (token: string) => Promise<HostSession>
): Promise<HostSession | null>;
