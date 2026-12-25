import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  AppState,
  ScrollView,
  Text,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  Platform,
  StatusBar,
  ActivityIndicator,
  Alert,
} from 'react-native';
import * as Network from 'expo-network';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { eventSyncApi, watchHostExpiry } from '../services/api';
import { isClosedEvent } from '../services/eventArchive';
import { hostBookmark, canManage } from '../services/hostSession';
import { HostCreateEventScreen, HostSignIn } from '../screens/host/HostCreateEventScreen';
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

type HostBookmark = { hostSession: HostSession; hostEvent: EventRecord; qrPayload: string; webFallbackUrl: string };
interface PersistedState {
  otherHosts: HostBookmark[];
  pendingConsent: boolean;
  route: Route;
  hostSession: HostSession | null;
  hostEvent: EventRecord | null;
  qrPayload: string;
  webFallbackUrl: string;
  guestSession: GuestSession | null;
}

export function AppNavigator() {
  const [activeHost, setActiveHost] = useState<HostSession | null>(null);
  const [restoring, setRestoring] = useState(true);
  useEffect(() => {
    let live = true;
    eventSyncApi.restoreHost().then(session => {
      if (live) setActiveHost(session);
    }).catch(() => {
      if (live) Alert.alert('Host session unavailable', 'Reconnect and reopen the app or sign in again.');
    }).finally(() => { if (live) setRestoring(false); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!activeHost) return;
    const check = () => {
      if (activeHost.refreshExpiresAt <= Date.now()) setActiveHost(null);
    };
    const timer = setInterval(check, 60000);
    const subscription = AppState.addEventListener('change', check);
    return () => { clearInterval(timer); subscription.remove(); };
  }, [activeHost]);

  useEffect(() => watchHostExpiry(token => {
    setActiveHost(current => current?.token === token ? null : current);
  }), []);

  function signOut() {
    setActiveHost(null);
    setRoute('role_select');
    if (activeHost) eventSyncApi.logoutHost().catch(() =>
      Alert.alert('Logout incomplete', 'Could not confirm local and server logout. Reconnect and check before sharing this device.'));
  }

  const [otherHosts, setOtherHosts] = useState<HostBookmark[]>([]);
  const [pendingConsent, setPendingConsent] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [route, setRoute] = useState<Route>('role_select');
  const [hostSession, setHostSession] = useState<HostSession | null>(null);
  const [hostEvent, setHostEvent] = useState<EventRecord | null>(null);
  const [qrPayload, setQrPayload] = useState('');
  const [webFallbackUrl, setWebFallbackUrl] = useState('');
  const [guestSession, setGuestSession] = useState<GuestSession | null>(null);
  const [managerInitialTab, setManagerInitialTab] = useState<'gallery' | 'invite'>('gallery');

  useEffect(() => {
    const retry = () => flushPendingLeaves().catch(() => {});
    const net = Network.addNetworkStateListener(state => { if (state.isConnected) retry(); });
    const app = AppState.addEventListener('change', state => { if (state === 'active') retry(); });
    const timer = setInterval(retry, 60000);
    return () => { net.remove(); app.remove(); clearInterval(timer); };
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await mobileSyncEngine.ensureInitialized();
        flushPendingLeaves().catch(() => {});
        const raw = await AsyncStorage.getItem(APP_STATE_KEY);
        if (raw && active) {
          const saved = JSON.parse(raw) as Partial<Omit<PersistedState, 'route'>> & { route?: string };
          setOtherHosts((saved.otherHosts || []).map(h => ({ ...h, hostSession: hostBookmark(h.hostSession) })));
          setPendingConsent(saved.pendingConsent ?? (saved.route === 'guest_consent'));
          if (saved.guestSession && mobileSyncEngine.isEventHalted(saved.guestSession.event.id)) saved.guestSession = null;
          if (saved.hostSession) setHostSession(hostBookmark(saved.hostSession));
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
      route, otherHosts, pendingConsent,
      hostSession,
      hostEvent,
      qrPayload,
      webFallbackUrl,
      guestSession,
    };
    AsyncStorage.setItem(APP_STATE_KEY, JSON.stringify(state)).catch(() => {});
  }, [hydrated, otherHosts, pendingConsent, route, hostSession, hostEvent, qrPayload, webFallbackUrl, guestSession]);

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
    setPendingConsent(false);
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

  function openHost(next: HostBookmark) {
    const previous = hostSession && hostEvent ? [{ hostSession, hostEvent, qrPayload, webFallbackUrl }] : [];
    setOtherHosts(list => [...previous, ...list].filter(h => h.hostEvent.id !== next.hostEvent.id));
    setHostSession(hostBookmark(next.hostSession));
    setHostEvent(next.hostEvent);
    setQrPayload(next.qrPayload);
    setWebFallbackUrl(next.webFallbackUrl);
    setManagerInitialTab('gallery');
    setRoute('host_manager');
  }

  const [archiveOpen, setArchiveOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (route !== 'role_select') return;
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 30000);
    const listener = AppState.addEventListener('change', update);
    return () => { clearInterval(timer); listener.remove(); };
  }, [route]);

  const savedHosts = hostSession && hostEvent
    ? [{ hostSession, hostEvent, qrPayload, webFallbackUrl }, ...otherHosts]
    : otherHosts;
  function shortcuts(closed: boolean) {
    const cards = savedHosts.filter(h => isClosedEvent(h.hostEvent, now) === closed).map(h => (
      <TouchableOpacity key={h.hostEvent.id} style={closed ? styles.closedCard : styles.resumeBtn}
        onPress={() => openHost(h)}>
        <Text style={styles.btnTitle}>{h.hostEvent.title}</Text>
        <Text style={styles.btnSub}>Host • {closed ? (h.hostEvent.status === 'archived' ? 'Archived' : 'Ended') : h.hostEvent.invite_code} • Manage event</Text>
      </TouchableOpacity>
    ));
    if (guestSession && isClosedEvent(guestSession.event, now) === closed) {
      cards.push(
        <TouchableOpacity key="guest" style={closed ? styles.closedCard : styles.guestResumeBtn}
          onPress={() => setRoute(pendingConsent ? 'guest_consent' : 'guest_home')}>
          <Text style={styles.btnTitle}>{guestSession.event.title}</Text>
          <Text style={styles.btnSub}>Guest • {guestSession.participant.display_name} • Open event</Text>
        </TouchableOpacity>
      );
    }
    return cards;
  }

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

  const closedCards = shortcuts(true);
  return (
    <SafeAreaView style={styles.safe}>
      {renderHeader()}

      {route === 'role_select' && (
        <ScrollView contentContainerStyle={[styles.home, { flex: undefined, flexGrow: 1 }]}>
          <View style={styles.heading}>
            <Text style={styles.logo}>EventSync</Text>
            {activeHost && (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Host account"
                style={styles.avatar} onPress={() => Alert.alert('Host account', activeHost.host.email, [
                  { text: 'Close', style: 'cancel' },
                  { text: 'Sign out', style: 'destructive', onPress: signOut },
                ])}>
                <Text style={styles.initial}>{activeHost.host.email.charAt(0).toUpperCase()}</Text>
              </TouchableOpacity>
            )}
          </View>
          <Text style={styles.tagline}>Collect original photos and videos from your guests.</Text>
          {shortcuts(false)}
          <TouchableOpacity style={styles.hostBtn} onPress={() => setRoute('host_create')}>
            <Text style={styles.btnTitle}>I&apos;m a Host</Text>
            <Text style={styles.btnSub}>Create an event & manage gallery, members, invites and exports</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.guestBtn} onPress={() => guestSession ? Alert.alert('Already joined', isClosedEvent(guestSession.event, now) ? 'Open your guest event in Event archive and leave it before joining another.' : 'Leave your current guest event before joining another.') : setRoute('guest_join')}>
            <Text style={styles.btnTitle}>I&apos;m a Guest</Text>
            <Text style={styles.btnSub}>Scan QR or enter invite code to auto-sync device camera captures</Text>
          </TouchableOpacity>
          {closedCards.length > 0 && (
            <View>
              <TouchableOpacity style={styles.archiveLink} accessibilityRole="button"
                accessibilityState={{ expanded: archiveOpen }} onPress={() => setArchiveOpen(open => !open)}>
                <Text style={styles.backText}>Event archive ({closedCards.length})</Text>
                <Text style={styles.backText}>{archiveOpen ? 'Hide' : 'Show'}</Text>
              </TouchableOpacity>
              {archiveOpen && closedCards}
            </View>
          )}
        </ScrollView>
      )}

      {(route === 'host_create' || route === 'host_manager') && restoring && <ActivityIndicator />}
      {(route === 'host_create' || route === 'host_manager') && !restoring && !activeHost && (
        <HostSignIn key={route} emailHint={route === 'host_manager' ? hostSession?.host.email : undefined}
          onVerified={setActiveHost} />
      )}
      {route === 'host_manager' && activeHost && !canManage(activeHost, hostSession) && (
        <TouchableOpacity style={styles.resumeBtn} onPress={signOut}>
          <Text style={styles.btnTitle}>Sign out and reopen with the original Google account</Text>
        </TouchableOpacity>
      )}
      {route === 'host_create' && activeHost && (
        <HostCreateEventScreen session={activeHost}
          onEventCreated={({ session, event, qrPayload: qr, webFallbackUrl: web }) => {
            openHost({ hostSession: session, hostEvent: event, qrPayload: qr, webFallbackUrl: web });
            setManagerInitialTab('invite');
            setRoute('host_manager');
          }}
        />
      )}

      {route === 'host_manager' && activeHost && canManage(activeHost, hostSession) && hostEvent && (
        <HostEventManagerScreen
          token={activeHost.token}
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
            setPendingConsent(true);
            setGuestSession(session);
            setRoute('guest_consent');
          }}
        />
      )}

      {route === 'guest_consent' && guestSession && (
        <GuestConsentSettingsScreen
          session={guestSession}
          isOnboarding
          onContinue={() => { setPendingConsent(false); setRoute('guest_home'); }}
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
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#DBEAFE', alignItems: 'center', justifyContent: 'center' },
  initial: { color: '#1E40AF', fontSize: 20, fontWeight: '800' },
  closedCard: { backgroundColor: '#334155', padding: 16, borderRadius: 16, marginBottom: 10 },
  archiveLink: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 18, marginTop: 18, borderTopWidth: 1, borderColor: '#CBD5E1' },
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
