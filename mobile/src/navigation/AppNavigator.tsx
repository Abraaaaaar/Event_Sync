import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  Platform,
  StatusBar,
  ActivityIndicator,
  Alert,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { HostCreateEventScreen } from '../screens/host/HostCreateEventScreen';
import { HostEventManagerScreen } from '../screens/host/HostEventManagerScreen';
import { GuestJoinScreen } from '../screens/guest/GuestJoinScreen';
import { GuestConsentSettingsScreen } from '../screens/guest/GuestConsentSettingsScreen';
import { GuestEventHomeScreen } from '../screens/guest/GuestEventHomeScreen';
import { mobileSyncEngine, setSessionRevokedHandler } from '../services/mediaWatcher';
import { flushPendingLeaves, teardownRevokedSession } from '../services/sessionLifecycle';
import type { EventRecord, GuestSession, HostSession } from '../types';

const APP_STATE_KEY = 'eventsync.persisted_nav_state.v1';

type Route =
  | 'role_select'
  | 'host_create'
  | 'host_manager'
  | 'guest_join'
  | 'guest_consent'
  | 'guest_home';

interface PersistedState {
  route: Route;
  hostSession: HostSession | null;
  hostEvent: EventRecord | null;
  qrPayload: string;
  webFallbackUrl: string;
  guestSession: GuestSession | null;
}

export function AppNavigator() {
  const [hydrated, setHydrated] = useState(false);
  const [route, setRoute] = useState<Route>('role_select');
  const [hostSession, setHostSession] = useState<HostSession | null>(null);
  const [hostEvent, setHostEvent] = useState<EventRecord | null>(null);
  const [qrPayload, setQrPayload] = useState('');
  const [webFallbackUrl, setWebFallbackUrl] = useState('');
  const [guestSession, setGuestSession] = useState<GuestSession | null>(null);
  const [managerInitialTab, setManagerInitialTab] = useState<'gallery' | 'invite'>('gallery');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await mobileSyncEngine.ensureInitialized();
        flushPendingLeaves().catch(() => {});
        const raw = await AsyncStorage.getItem(APP_STATE_KEY);
        if (raw && active) {
          const saved = JSON.parse(raw) as Partial<Omit<PersistedState, 'route'>> & { route?: string };
          if (saved.hostSession) setHostSession(saved.hostSession);
          if (saved.hostEvent) setHostEvent(saved.hostEvent);
          if (saved.qrPayload) setQrPayload(saved.qrPayload);
          if (saved.webFallbackUrl) setWebFallbackUrl(saved.webFallbackUrl);
          if (saved.guestSession) setGuestSession(saved.guestSession);

          if (
            (saved.route === 'guest_home' || saved.route === 'guest_settings' || saved.route === 'guest_capture') &&
            saved.guestSession
          ) {
            setRoute('guest_home');
          } else if (saved.route === 'guest_consent' && saved.guestSession) {
            setRoute('guest_consent');
          } else if (saved.route === 'host_manager' && saved.hostSession && saved.hostEvent) {
            setRoute('host_manager');
          }
        }
      } catch {
        // Fallback to role_select
      } finally {
        if (active) setHydrated(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const state: PersistedState = {
      route,
      hostSession,
      hostEvent,
      qrPayload,
      webFallbackUrl,
      guestSession,
    };
    AsyncStorage.setItem(APP_STATE_KEY, JSON.stringify(state)).catch(() => {});
  }, [hydrated, route, hostSession, hostEvent, qrPayload, webFallbackUrl, guestSession]);

  // Global revocation handler: if sync engine hits SESSION_REVOKED / MEMBER_BANNED / EVENT_ARCHIVED
  useEffect(() => {
    setSessionRevokedHandler(async (eventId, _code, message) => {
      await teardownRevokedSession(eventId);
      setGuestSession((curr) => (curr?.event.id === eventId ? null : curr));
      setRoute('role_select');
      Alert.alert('Session Ended', message || "You're no longer in this event.");
    });
    return () => setSessionRevokedHandler(null);
  }, []);

  // Stable memoized callbacks prevent child useEffect refresh loops
  const handleHostEventUpdated = useCallback(
    (updatedEvent: EventRecord, qr?: { qrPayload: string; webFallbackUrl: string }) => {
      setHostEvent(updatedEvent);
      if (qr) {
        setQrPayload(qr.qrPayload);
        setWebFallbackUrl(qr.webFallbackUrl);
      }
    },
    []
  );

  const handleGuestSessionUpdated = useCallback((next: GuestSession) => {
    setGuestSession(next);
  }, []);

  const handleGuestLeft = useCallback(() => {
    setGuestSession(null);
    setRoute('role_select');
  }, []);

  const handleGuestRevoked = useCallback(async (msg: string) => {
    setGuestSession((curr) => {
      if (curr?.event.id) {
        teardownRevokedSession(curr.event.id).catch(() => {});
      }
      return null;
    });
    setRoute('role_select');
    Alert.alert('Session Ended', msg || "You're no longer in this event.");
  }, []);

  function renderHeader() {
    if (route === 'role_select') return null;
    const headerTitle =
      route === 'host_manager' || route === 'guest_home' ? 'Event Manager' : 'EventSync';
    return (
      <View style={styles.topBar}>
        <TouchableOpacity
          style={styles.backBtn}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          onPress={() => setRoute('role_select')}
        >
          <Text style={styles.backText}>← Home</Text>
        </TouchableOpacity>
        <Text style={styles.brand}>{headerTitle}</Text>
        <View style={{ width: 64 }} />
      </View>
    );
  }

  if (!hydrated) {
    return (
      <SafeAreaView style={[styles.safe, styles.center]}>
        <ActivityIndicator size="large" color="#2563EB" />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      {renderHeader()}

      {route === 'role_select' && (
        <View style={styles.home}>
          <Text style={styles.logo}>EventSync</Text>
          <Text style={styles.tagline}>
            Full-resolution event photos & videos synced automatically from your device camera into isolated guest albums.
          </Text>

          {hostSession && hostEvent && (
            <TouchableOpacity
              style={styles.resumeBtn}
              onPress={() => {
                setManagerInitialTab('gallery');
                setRoute('host_manager');
              }}
              onLongPress={() => {
                setHostSession(null);
                setHostEvent(null);
                setQrPayload('');
                setWebFallbackUrl('');
              }}
            >
              <Text style={styles.btnTitle}>Open Event Manager ({hostEvent.invite_code})</Text>
              <Text style={styles.btnSub}>
                &quot;{hostEvent.title}&quot; • Host • Gallery, Members, Invite & Settings
              </Text>
            </TouchableOpacity>
          )}

          {guestSession && (
            <TouchableOpacity
              style={styles.guestResumeBtn}
              onPress={() => setRoute('guest_home')}
            >
              <Text style={styles.btnTitle}>
                Open Event Manager ({guestSession.event.invite_code})
              </Text>
              <Text style={styles.btnSub}>
                Guest: {guestSession.participant.display_name} • Gallery, Queue, Invite & Settings
              </Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity style={styles.hostBtn} onPress={() => setRoute('host_create')}>
            <Text style={styles.btnTitle}>I&apos;m a Host</Text>
            <Text style={styles.btnSub}>Create an event & manage gallery, members, invites and exports</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.guestBtn} onPress={() => setRoute('guest_join')}>
            <Text style={styles.btnTitle}>I&apos;m a Guest</Text>
            <Text style={styles.btnSub}>Scan QR or enter invite code to auto-sync device camera captures</Text>
          </TouchableOpacity>
        </View>
      )}

      {route === 'host_create' && (
        <HostCreateEventScreen
          onEventCreated={({ session, event, qrPayload: qr, webFallbackUrl: web }) => {
            setHostSession(session);
            setHostEvent(event);
            setQrPayload(qr);
            setWebFallbackUrl(web);
            setManagerInitialTab('invite');
            setRoute('host_manager');
          }}
        />
      )}

      {route === 'host_manager' && hostSession && hostEvent && (
        <HostEventManagerScreen
          token={hostSession.token}
          event={hostEvent}
          qrPayload={qrPayload}
          webFallbackUrl={webFallbackUrl}
          initialTab={managerInitialTab}
          onEventUpdated={handleHostEventUpdated}
        />
      )}

      {route === 'guest_join' && (
        <GuestJoinScreen
          onJoined={(session) => {
            setGuestSession(session);
            setRoute('guest_consent');
          }}
        />
      )}

      {route === 'guest_consent' && guestSession && (
        <GuestConsentSettingsScreen
          session={guestSession}
          isOnboarding
          onContinue={() => setRoute('guest_home')}
          onLeftEvent={handleGuestLeft}
        />
      )}

      {route === 'guest_home' && guestSession && (
        <GuestEventHomeScreen
          session={guestSession}
          onSessionUpdated={handleGuestSessionUpdated}
          onLeftEvent={handleGuestLeft}
          onSessionRevoked={handleGuestRevoked}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ?? 32) : 0,
  },
  center: { alignItems: 'center', justifyContent: 'center' },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  backBtn: { paddingVertical: 4, paddingRight: 8 },
  backText: { color: '#2563EB', fontWeight: '700', fontSize: 15 },
  brand: { fontWeight: '800', fontSize: 16, color: '#0F172A' },
  home: { flex: 1, padding: 24, justifyContent: 'center' },
  logo: { fontSize: 34, fontWeight: '800', color: '#0F172A', marginBottom: 8 },
  tagline: { fontSize: 15, color: '#475569', lineHeight: 22, marginBottom: 28 },
  resumeBtn: { backgroundColor: '#16A34A', padding: 18, borderRadius: 16, marginBottom: 14 },
  guestResumeBtn: { backgroundColor: '#0284C7', padding: 18, borderRadius: 16, marginBottom: 14 },
  hostBtn: { backgroundColor: '#2563EB', padding: 18, borderRadius: 16, marginBottom: 14 },
  guestBtn: { backgroundColor: '#0F172A', padding: 18, borderRadius: 16 },
  btnTitle: { color: '#FFFFFF', fontSize: 18, fontWeight: '700', marginBottom: 4 },
  btnSub: { color: '#E2E8F0', fontSize: 13 },
});
