import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Share } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import type { EventRecord } from '../../types';

interface Props {
  event: EventRecord;
  qrPayload: string;
  webFallbackUrl: string;
  onOpenGallery: () => void;
}

export function HostQrShareScreen({ event, qrPayload, webFallbackUrl, onOpenGallery }: Props) {
  async function handleShareInvite() {
    await Share.share({
      message: `Join "${event.title}" on EventSync! Invite code: ${event.invite_code}\nApp link: ${qrPayload}\nWeb fallback: ${webFallbackUrl}`,
    });
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{event.title}</Text>
      <Text style={styles.windowText}>
        Active window: {new Date(event.starts_at).toLocaleTimeString()} –{' '}
        {new Date(event.ends_at).toLocaleTimeString()}
      </Text>

      <View style={styles.qrCard}>
        <QRCode value={qrPayload} size={220} backgroundColor="#FFFFFF" color="#0F172A" />
        <Text style={styles.codeLabel}>INVITE CODE</Text>
        <Text style={styles.codeValue}>{event.invite_code}</Text>
      </View>

      <Text style={styles.helper}>
        Guests scan this QR code or enter the 6-character code to join with zero passwords.
      </Text>

      <TouchableOpacity style={styles.primaryBtn} onPress={handleShareInvite}>
        <Text style={styles.primaryBtnText}>Share Invite Link</Text>
      </TouchableOpacity>

      <TouchableOpacity style={styles.secondaryBtn} onPress={onOpenGallery}>
        <Text style={styles.secondaryBtnText}>Open Live Event Gallery</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 24, backgroundColor: '#F8FAFC', alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 24, fontWeight: '700', color: '#0F172A', textAlign: 'center' },
  windowText: { fontSize: 13, color: '#475569', marginTop: 6, marginBottom: 24 },
  qrCard: {
    backgroundColor: '#FFFFFF',
    padding: 24,
    borderRadius: 18,
    alignItems: 'center',
    shadowColor: '#0F172A',
    shadowOpacity: 0.08,
    shadowRadius: 12,
    elevation: 4,
  },
  codeLabel: { marginTop: 18, fontSize: 11, fontWeight: '700', letterSpacing: 1.4, color: '#64748B' },
  codeValue: { fontSize: 28, fontWeight: '800', letterSpacing: 4, color: '#2563EB', marginTop: 4 },
  helper: { textAlign: 'center', color: '#64748B', fontSize: 13, marginTop: 18, marginBottom: 24, paddingHorizontal: 12 },
  primaryBtn: { backgroundColor: '#2563EB', borderRadius: 12, paddingVertical: 14, width: '100%', alignItems: 'center' },
  primaryBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  secondaryBtn: {
    marginTop: 12,
    backgroundColor: '#E2E8F0',
    borderRadius: 12,
    paddingVertical: 14,
    width: '100%',
    alignItems: 'center',
  },
  secondaryBtnText: { color: '#0F172A', fontSize: 15, fontWeight: '700' },
});
