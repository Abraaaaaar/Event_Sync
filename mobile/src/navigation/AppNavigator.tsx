import React, { useEffect, useState } from 'react';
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
  | 'guest_home'
  | 'guest_settings';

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
        await mobileSyncEngine.init();
        flushPendingLeaves().catch(() => {});
        const raw = await AsyncStorage.getItem(APP_STATE_KEY);
        if (raw && active) {
          const saved = JSON.parse(raw) as Partial<PersistedState>;
          if (saved.hostSession) setHostSession(saved.hostSession);
          if (saved.hostEvent) setHostEvent(saved.hostEvent);
          if (saved.qrPayload) setQrPayload(saved.qrPayload);
          if (saved.webFallbackUrl) setWebFallbackUrl(saved.webFallbackUrl);
          if (saved.guestSession) setGuestSession(saved.guestSession);

          if ((saved.route === 'guest_home' || saved.route === 'guest_settings') && saved.guestSession) {
            setRoute(saved.route);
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

  function renderHeader() {
    if (route === 'role_select') return null;
    return (
      <View style={styles.topBar}>
        <TouchableOpacity
          style={styles.backBtn}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          onPress={() => setRoute('role_select')}
        >
          <Text style={styles.backText}>← Home</Text>
        </TouchableOpacity>
        <Text style={styles.brand}>
          {route === 'host_manager' ? 'Event Manager' : 'EventSync'}
        </Text>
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
            Full-resolution event photos & videos synced automatically—into isolated guest albums.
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
                &quot;{hostEvent.title}&quot; • Gallery, Members, Invite & Settings (long-press to clear)
              </Text>
            </TouchableOpacity>
          )}

          {guestSession && (
            <TouchableOpacity
              style={styles.guestResumeBtn}
              onPress={() => setRoute('guest_home')}
            >
              <Text style={styles.btnTitle}>
                Active Guest: {guestSession.participant.display_name} ({guestSession.event.invite_code})
              </Text>
              <Text style={styles.btnSub}>Return to camera, My Album, queue & settings</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity style={styles.hostBtn} onPress={() => setRoute('host_create')}>
            <Text style={styles.btnTitle}>I&apos;m a Host</Text>
            <Text style={styles.btnSub}>Create an event & manage gallery, members, invites and exports</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.guestBtn} onPress={() => setRoute('guest_join')}>
            <Text style={styles.btnTitle}>I&apos;m a Guest</Text>
            <Text style={styles.btnSub}>Scan QR or enter invite code to auto-sync event captures</Text>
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
          onEventUpdated={(updatedEvent, qr) => {
            setHostEvent(updatedEvent);
            if (qr) {
              setQrPayload(qr.qrPayload);
              setWebFallbackUrl(qr.webFallbackUrl);
            }
          }}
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
          onLeftEvent={() => {
            setGuestSession(null);
            setRoute('role_select');
          }}
        />
      )}

      {route === 'guest_home' && guestSession && (
        <GuestEventHomeScreen
          session={guestSession}
          onSessionUpdated={(next) => setGuestSession(next)}
          onOpenSettings={() => setRoute('guest_settings')}
          onSessionRevoked={async (msg) => {
            await teardownRevokedSession(guestSession.event.id);
            setGuestSession(null);
            setRoute('role_select');
            Alert.alert('Session Ended', msg || "You're no longer in this event.");
          }}
        />
      )}

      {route === 'guest_settings' && guestSession && (
        <GuestConsentSettingsScreen
          session={guestSession}
          isOnboarding={false}
          onContinue={() => setRoute('guest_home')}
          onLeftEvent={() => {
            setGuestSession(null);
            setRoute('role_select');
          }}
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
