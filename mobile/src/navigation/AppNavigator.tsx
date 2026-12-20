import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  Platform,
  StatusBar,
} from 'react-native';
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

type Route =
  | 'role_select'
  | 'host_create'
  | 'host_qr'
  | 'host_gallery'
  | 'guest_join'
  | 'guest_consent'
  | 'guest_capture'
  | 'guest_queue';

export function AppNavigator() {
  const [route, setRoute] = useState<Route>('role_select');
  const [hostSession, setHostSession] = useState<HostSession | null>(null);
  const [hostEvent, setHostEvent] = useState<EventRecord | null>(null);
  const [qrPayload, setQrPayload] = useState('');
  const [webFallbackUrl, setWebFallbackUrl] = useState('');
  const [guestSession, setGuestSession] = useState<GuestSession | null>(null);

  useEffect(() => {
    mobileSyncEngine.init();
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
        <Text style={styles.brand}>EventSync</Text>
        <View style={{ width: 64 }} />
      </View>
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
            <TouchableOpacity style={styles.resumeBtn} onPress={() => setRoute('host_gallery')}>
              <Text style={styles.btnTitle}>Open Host Gallery ({hostEvent.invite_code})</Text>
              <Text style={styles.btnSub}>View synced photos, moderate & export ZIP for &quot;{hostEvent.title}&quot;</Text>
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
              <Text style={styles.btnTitle}>Active Guest Event ({guestSession.event.invite_code})</Text>
              <Text style={styles.btnSub}>Return to sync controls & queue (long-press to stop & leave)</Text>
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
