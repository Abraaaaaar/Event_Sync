import type { HostSession } from '../types';
export type HostCredentials = HostSession & { refreshToken: string };
export function createRenewal(
  store: typeof import('expo-secure-store'), origin: string,
  renew: (token: string) => Promise<HostCredentials>,
  revoke: (token: string) => Promise<unknown>,
  expired: (token: string) => void
): {
  login(session: HostCredentials): Promise<HostSession>;
  restore(): Promise<HostSession | null>;
  access(handle: string, rejected?: string): Promise<string>;
  logout(): Promise<void>;
};
