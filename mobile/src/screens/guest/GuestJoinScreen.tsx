import React, { useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { eventSyncApi } from '../../services/api';
import { getOrCreateDeviceInstallId } from '../../services/sessionLifecycle';
import { mobileSyncEngine } from '../../services/mediaWatcher';
import type { GuestSession } from '../../types';

interface Props {
  onJoined: (session: GuestSession) => void;
}

export function GuestJoinScreen({ onJoined }: Props) {
  const nameInputRef = useRef<any>(null);
  const [displayName, setDisplayName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [qrScannedBanner, setQrScannedBanner] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();

  async function submitJoin(codeToUse: string) {
    const clean = codeToUse.replace(/^eventsync:\/\/join\//i, '').trim().toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(clean)) {
      Alert.alert('Invalid Code', 'Enter the 6-character invite code or scan the event QR code.');
      return;
    }
    setLoading(true);
    try {
      const deviceInstallId = await getOrCreateDeviceInstallId();
      const session = await eventSyncApi.joinEvent(clean, displayName.trim() || 'Guest', deviceInstallId);
      await mobileSyncEngine.unhaltEvent(session.event.id);
      setScannerOpen(false);
      onJoined(session);
    } catch (err: any) {
      Alert.alert('Could Not Join', err?.message || 'Check the invite code and try again.');
    } finally {
      setLoading(false);
    }
  }

  async function openScanner() {
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        Alert.alert('Camera Permission Needed', 'Grant camera access to scan QR codes, or enter the code manually.');
        return;
      }
    }
    setScannerOpen(true);
  }

  if (scannerOpen) {
    return (
      <View style={styles.scannerContainer}>
        <CameraView
          key="qr-scanner"
          style={{ flex: 1, width: '100%' }}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onMountError={(e) => Alert.alert('Scanner Error', e?.message || 'Could not start camera.')}
          onBarcodeScanned={({ data }) => {
            if (loading || !data) return;
            const extracted = data.replace(/^eventsync:\/\/join\//i, '').trim().toUpperCase();
            setInviteCode(extracted);
            setScannerOpen(false);

            if (displayName.trim().length > 0) {
              submitJoin(extracted);
            } else {
              setQrScannedBanner(true);
              setTimeout(() => nameInputRef.current?.focus(), 200);
            }
          }}
        />
        <View style={styles.scannerOverlay}>
          <Text style={styles.scannerHint}>Point your camera at the host&apos;s EventSync QR code</Text>
          <TouchableOpacity style={styles.cancelBtn} onPress={() => setScannerOpen(false)}>
            <Text style={styles.cancelText}>Enter Code Manually</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>Join an Event</Text>
      <Text style={styles.subtitle}>No password needed. Enter your name, then scan the QR code or type the code.</Text>

      {qrScannedBanner && (
        <View style={styles.scannedBanner}>
          <Text style={styles.scannedText}>
            QR scanned ({inviteCode})! Enter your name below and tap Join Event.
          </Text>
        </View>
      )}

      <Text style={styles.label}>Your Name</Text>
      <TextInput
        ref={nameInputRef}
        style={styles.input}
        value={displayName}
        onChangeText={(t) => {
          setDisplayName(t);
          if (qrScannedBanner && t.trim().length > 0) setQrScannedBanner(false);
        }}
        placeholder="e.g., Alex"
      />

      <TouchableOpacity style={styles.scanBtn} onPress={openScanner}>
        <Text style={styles.scanBtnText}>Scan Event QR Code</Text>
      </TouchableOpacity>

      <Text style={styles.divider}>OR ENTER CODE MANUALLY</Text>

      <Text style={styles.label}>Invite Code</Text>
      <TextInput
        style={[styles.input, styles.codeInput]}
        value={inviteCode}
        onChangeText={(t) => setInviteCode(t.toUpperCase())}
        placeholder="ABC123"
        autoCapitalize="characters"
        maxLength={12}
      />

      <TouchableOpacity style={styles.joinBtn} onPress={() => submitJoin(inviteCode)} disabled={loading}>
        {loading ? <ActivityIndicator color="#fff" /> : <Text style={styles.joinBtnText}>Join Event</Text>}
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 24, backgroundColor: '#F8FAFC' },
  heading: { fontSize: 26, fontWeight: '700', color: '#0F172A', marginBottom: 6 },
  subtitle: { fontSize: 14, color: '#475569', marginBottom: 18, lineHeight: 20 },
  scannedBanner: {
    backgroundColor: '#DCFCE7',
    borderWidth: 1,
    borderColor: '#86EFAC',
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  scannedText: { color: '#166534', fontWeight: '700', fontSize: 13 },
  scanBtn: { marginTop: 16, backgroundColor: '#2563EB', borderRadius: 12, paddingVertical: 15, alignItems: 'center' },
  scanBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  divider: { textAlign: 'center', color: '#94A3B8', fontSize: 11, fontWeight: '700', marginVertical: 18, letterSpacing: 1 },
  label: { fontSize: 13, fontWeight: '600', color: '#334155', marginBottom: 6, marginTop: 6 },
  input: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: '#0F172A',
  },
  codeInput: { letterSpacing: 3, fontWeight: '700', fontSize: 18 },
  joinBtn: { marginTop: 22, backgroundColor: '#0F172A', borderRadius: 12, paddingVertical: 15, alignItems: 'center' },
  joinBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  scannerContainer: { flex: 1, backgroundColor: '#000' },
  scannerOverlay: {
    position: 'absolute',
    bottom: 40,
    left: 20,
    right: 20,
    alignItems: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    padding: 18,
    borderRadius: 14,
  },
  scannerHint: { color: '#F8FAFC', fontSize: 14, textAlign: 'center', marginBottom: 12 },
  cancelBtn: { paddingVertical: 8, paddingHorizontal: 16, backgroundColor: '#334155', borderRadius: 8 },
  cancelText: { color: '#FFFFFF', fontWeight: '700' },
});
