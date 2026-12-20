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
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { HostCreateEventScreen } from '../screens/host/HostCreateEventScreen';
import { HostQrShareScreen } from '../screens/host/HostQrShareScreen';
import { HostGalleryScreen } from '../screens/host/HostGalleryScreen';
import { GuestJoinScreen } from '../screens/guest/GuestJoinScreen';
import { GuestConsentSettingsScreen } from '../screens/guest/GuestConsentSettingsScreen';
import { GuestCaptureScreen } from '../screens/guest/GuestCaptureScreen';
import { GuestUploadQueueScreen } from '../screens/guest/GuestUploadQueueScreen';
import { mobileSyncEngine } from '../services/mediaWatcher';
import { stopForegroundSync } from '../services/foregroundSyncService';
import type { EventRecord, GuestSession, HostSession } from '../types';

const APP_STATE_KEY = 'eventsync.persisted_nav_state.v1';

type Route =
  | 'role_select'
  | 'host_create'
  | 'host_qr'
  | 'host_gallery'
  | 'guest_join'
  | 'guest_consent'
  | 'guest_capture'
  | 'guest_queue';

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

  // Restore saved Host/Guest session & active screen so switching to the stock Camera
  // app or backgrounding EventSync NEVER resets your profile.
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await mobileSyncEngine.init();
        const raw = await AsyncStorage.getItem(APP_STATE_KEY);
        if (raw && active) {
          const saved = JSON.parse(raw) as Partial<PersistedState>;
          if (saved.hostSession) setHostSession(saved.hostSession);
          if (saved.hostEvent) setHostEvent(saved.hostEvent);
          if (saved.qrPayload) setQrPayload(saved.qrPayload);
          if (saved.webFallbackUrl) setWebFallbackUrl(saved.webFallbackUrl);
          if (saved.guestSession) setGuestSession(saved.guestSession);

          // Only restore a route if its required session data exists
          if (saved.route === 'guest_capture' && saved.guestSession) {
            setRoute('guest_capture');
          } else if (saved.route === 'guest_queue' && saved.guestSession) {
            setRoute('guest_queue');
          } else if (saved.route === 'guest_consent' && saved.guestSession) {
            setRoute('guest_consent');
          } else if (saved.route === 'host_gallery' && saved.hostSession && saved.hostEvent) {
            setRoute('host_gallery');
          } else if (saved.route === 'host_qr' && saved.hostEvent) {
            setRoute('host_qr');
          }
        }
      } catch {
        // Fallback to role_select if storage is corrupted
      } finally {
        if (active) setHydrated(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Persist every session/route change immediately to AsyncStorage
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
        <Text style={styles.brand}>EventSync</Text>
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
            Full-resolution event photos & videos synced automatically—without chasing guests.
          </Text>

          {hostSession && hostEvent && (
            <TouchableOpacity
              style={styles.resumeBtn}
              onPress={() => setRoute('host_gallery')}
              onLongPress={() => {
                setHostSession(null);
                setHostEvent(null);
                setQrPayload('');
                setWebFallbackUrl('');
              }}
            >
              <Text style={styles.btnTitle}>Open Host Gallery ({hostEvent.invite_code})</Text>
              <Text style={styles.btnSub}>
                &quot;{hostEvent.title}&quot; • Long-press to clear host session
              </Text>
            </TouchableOpacity>
          )}

          {guestSession && (
            <TouchableOpacity
              style={styles.guestResumeBtn}
              onPress={() => setRoute('guest_capture')}
              onLongPress={() => {
                stopForegroundSync().catch(() => {});
                setGuestSession(null);
              }}
            >
              <Text style={styles.btnTitle}>
                Active Guest: {guestSession.participant.display_name} ({guestSession.event.invite_code})
              </Text>
              <Text style={styles.btnSub}>Return to sync controls & queue (long-press to leave event)</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity style={styles.hostBtn} onPress={() => setRoute('host_create')}>
            <Text style={styles.btnTitle}>I&apos;m a Host</Text>
            <Text style={styles.btnSub}>Create an event, share a QR code, moderate & export ZIP</Text>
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
            setRoute('host_qr');
          }}
        />
      )}

      {route === 'host_qr' && hostEvent && (
        <HostQrShareScreen
          event={hostEvent}
          qrPayload={qrPayload}
          webFallbackUrl={webFallbackUrl}
          onOpenGallery={() => setRoute('host_gallery')}
        />
      )}

      {route === 'host_gallery' && hostSession && hostEvent && (
        <HostGalleryScreen
          token={hostSession.token}
          event={hostEvent}
          onShowQr={() => setRoute('host_qr')}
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
          onContinue={() => setRoute('guest_capture')}
        />
      )}

      {route === 'guest_capture' && guestSession && (
        <GuestCaptureScreen
          session={guestSession}
          onOpenQueue={() => setRoute('guest_queue')}
          onOpenSettings={() => setRoute('guest_consent')}
        />
      )}

      {route === 'guest_queue' && guestSession && (
        <GuestUploadQueueScreen
          session={guestSession}
          onBackToCapture={() => setRoute('guest_capture')}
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
