import { googleHostSession } from '../../services/hostSession';
import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Switch,
  StyleSheet,
  ScrollView,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { eventSyncApi } from '../../services/api';
import type { EventRecord, HostSession } from '../../types';

interface Props {
  session: HostSession;
  onEventCreated: (params: {
    session: HostSession;
    event: EventRecord;
    qrPayload: string;
    webFallbackUrl: string;
  }) => void;
}

export function HostCreateEventScreen({ session, onEventCreated }: Props) {
  const [title, setTitle] = useState('');
  const [durationHours, setDurationHours] = useState('4');
  const [quotaGb, setQuotaGb] = useState('5');
  // Required explicit choice — no pre-selection
  const [allowGuestViewMainGallery, setAllowGuestViewMainGallery] = useState<boolean | null>(null);
  const [uploadFlushMinutes, setUploadFlushMinutes] = useState<number>(15);
  const [allowGuestWithdrawOnLeave, setAllowGuestWithdrawOnLeave] = useState(false);
  const [loading, setLoading] = useState(false);

  const canSubmit = !loading && title.trim().length >= 2 && allowGuestViewMainGallery !== null;

  async function handleCreate() {
    if (title.trim().length < 2) {
      Alert.alert('Missing Title', 'Enter an event title (at least 2 characters).');
      return;
    }
    if (allowGuestViewMainGallery === null) {
      Alert.alert('Choose Gallery Visibility', 'Select whether guests can view the Event Gallery.');
      return;
    }

    const hours = Math.max(0.5, Number(durationHours) || 4);
    const maxStorageBytes = Math.max(1, Number(quotaGb) || 5) * 1024 * 1024 * 1024;
    const startsAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const endsAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();

    setLoading(true);
    try {
      const created = await eventSyncApi.createEvent(session.token, {
        title: title.trim(),
        startsAt,
        endsAt,
        maxStorageBytes,
        allowGuestViewMainGallery,
        uploadFlushMinutes,
        allowGuestWithdrawOnLeave,
      });
      onEventCreated({
        session,
        event: created.event,
        qrPayload: created.qrPayload,
        webFallbackUrl: created.webFallbackUrl,
      });
    } catch (err: any) {
      Alert.alert('Could Not Create Event', err?.message || 'Check your API connection.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.heading}>Create Event</Text>
      <Text style={styles.subtitle}>
        Define the active window and privacy rules. Guests automatically get their own isolated album.
      </Text>

      <Text>Signed in as {session.host.email}</Text>
      <Text style={styles.label}>Event Title</Text>
      <TextInput
        style={styles.input}
        value={title}
        onChangeText={setTitle}
        placeholder="e.g., Maya & Leo's Wedding"
      />

      <View style={styles.row}>
        <View style={styles.half}>
          <Text style={styles.label}>Window (Hours)</Text>
          <TextInput
            style={styles.input}
            value={durationHours}
            onChangeText={setDurationHours}
            keyboardType="numeric"
          />
        </View>
        <View style={styles.half}>
          <Text style={styles.label}>Storage Quota (GB)</Text>
          <TextInput
            style={styles.input}
            value={quotaGb}
            onChangeText={setQuotaGb}
            keyboardType="numeric"
          />
        </View>
      </View>

      <Text style={styles.sectionTitle}>What can guests see? (Required)</Text>
      <TouchableOpacity
        style={[styles.radioCard, allowGuestViewMainGallery === false && styles.radioCardSelected]}
        onPress={() => setAllowGuestViewMainGallery(false)}
      >
        <Text style={styles.radioTitle}>
          {allowGuestViewMainGallery === false ? '◉ ' : '○ '}Private: guests see only their own uploads
        </Text>
        <Text style={styles.radioSub}>
          Only you can browse all guest albums. Guests see their own album and queue.
        </Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.radioCard, allowGuestViewMainGallery === true && styles.radioCardSelected]}
        onPress={() => setAllowGuestViewMainGallery(true)}
      >
        <Text style={styles.radioTitle}>
          {allowGuestViewMainGallery === true ? '◉ ' : '○ '}Shared: guests can browse the Event Gallery
        </Text>
        <Text style={styles.radioSub}>
          Guests can view everyone&apos;s approved albums and Highlights. You can change this anytime.
        </Text>
      </TouchableOpacity>

      <Text style={styles.sectionTitle}>After the event ends (upload grace period)</Text>
      <View style={styles.segmentRow}>
        {[0, 15, 30].map((mins) => (
          <TouchableOpacity
            key={mins}
            style={[styles.segmentBtn, uploadFlushMinutes === mins && styles.segmentBtnActive]}
            onPress={() => setUploadFlushMinutes(mins)}
          >
            <Text style={[styles.segmentText, uploadFlushMinutes === mins && styles.segmentTextActive]}>
              {mins === 0 ? 'Stop now' : `${mins} min`}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <View style={styles.switchRow}>
        <View style={{ flex: 1, paddingRight: 12 }}>
          <Text style={styles.switchTitle}>Let guests remove their photos when leaving</Text>
          <Text style={styles.switchSub}>Off by default. Already-uploaded photos stay in your archive.</Text>
        </View>
        <Switch value={allowGuestWithdrawOnLeave} onValueChange={setAllowGuestWithdrawOnLeave} />
      </View>

      <TouchableOpacity
        style={[styles.button, !canSubmit && styles.buttonDisabled]}
        onPress={handleCreate}
        disabled={!canSubmit}
      >
        {loading ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={styles.buttonText}>
            {allowGuestViewMainGallery === null ? 'Choose who can see photos' : 'Create Event & Open Event Manager'}
          </Text>
        )}
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, backgroundColor: '#F8FAFC', flexGrow: 1 },
  heading: { fontSize: 26, fontWeight: '700', color: '#0F172A', marginBottom: 6 },
  subtitle: { fontSize: 14, color: '#475569', marginBottom: 16, lineHeight: 20 },
  label: { fontSize: 13, fontWeight: '600', color: '#334155', marginBottom: 6, marginTop: 10 },
  sectionTitle: { fontSize: 14, fontWeight: '700', color: '#0F172A', marginTop: 18, marginBottom: 8 },
  input: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
    color: '#0F172A',
  },
  row: { flexDirection: 'row', gap: 12 },
  half: { flex: 1 },
  radioCard: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    padding: 14,
    marginBottom: 10,
  },
  radioCardSelected: { borderColor: '#2563EB', backgroundColor: '#EFF6FF' },
  radioTitle: { fontSize: 14, fontWeight: '700', color: '#0F172A', marginBottom: 4 },
  radioSub: { fontSize: 12, color: '#475569', lineHeight: 17 },
  segmentRow: { flexDirection: 'row', gap: 8 },
  segmentBtn: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  segmentBtnActive: { backgroundColor: '#2563EB', borderColor: '#2563EB' },
  segmentText: { fontSize: 13, fontWeight: '700', color: '#334155' },
  segmentTextActive: { color: '#FFFFFF' },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 14,
    marginTop: 16,
  },
  switchTitle: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  switchSub: { fontSize: 12, color: '#64748B', marginTop: 2 },
  button: {
    marginTop: 22,
    marginBottom: 24,
    backgroundColor: '#2563EB',
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
  },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
});


export function HostSignIn({ emailHint, onVerified }: {
  emailHint?: string;
  onVerified: (session: HostSession) => void;
}) {
  const [busy, setBusy] = useState(false);

  async function signIn() {
    const webClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim();
    if (!webClientId) {
      Alert.alert('Google Sign-In unavailable', 'This build needs a Google Web client ID.');
      return;
    }
    setBusy(true);
    try {
      // Load the native module only when a host starts sign-in.
      const { GoogleSignin } = await import('@react-native-google-signin/google-signin');
      const session = await googleHostSession(GoogleSignin, webClientId, eventSyncApi.signInWithGoogle);
      if (session) onVerified(session);
    } catch (err: any) {
      Alert.alert('Google Sign-In failed', err?.code === 'HOST_LINK_REQUIRED'
        ? 'Your existing host account needs ownership review.'
        : 'Check your connection and Google Sign-In setup, then try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.heading}>Host sign-in</Text>
      <Text style={styles.subtitle}>{emailHint ? 'Use the Google account for ' + emailHint :
        'Sign in to create and manage events. Guests can join without an account.'}</Text>
      <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={signIn}
        style={{ padding: 16, borderRadius: 24, borderWidth: 1, borderColor: '#747775', backgroundColor: '#fff' }}>
        <Text style={{ textAlign: 'center', color: '#1f1f1f', fontWeight: '600' }}>Continue with Google</Text>
      </TouchableOpacity>
      {busy && <ActivityIndicator />}
    </ScrollView>
  );
}
