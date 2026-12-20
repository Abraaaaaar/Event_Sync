import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { eventSyncApi } from '../../services/api';
import type { EventRecord, HostSession } from '../../types';

interface Props {
  onEventCreated: (params: {
    session: HostSession;
    event: EventRecord;
    qrPayload: string;
    webFallbackUrl: string;
  }) => void;
}

export function HostCreateEventScreen({ onEventCreated }: Props) {
  const [hostEmail, setHostEmail] = useState('host@example.com');
  const [hostName, setHostName] = useState('Event Host');
  const [title, setTitle] = useState('');
  const [durationHours, setDurationHours] = useState('4');
  const [quotaGb, setQuotaGb] = useState('5');
  const [loading, setLoading] = useState(false);

  async function handleCreate() {
    if (title.trim().length < 2) {
      Alert.alert('Missing Title', 'Enter an event title (at least 2 characters).');
      return;
    }

    const hours = Math.max(0.5, Number(durationHours) || 4);
    const maxStorageBytes = Math.max(1, Number(quotaGb) || 5) * 1024 * 1024 * 1024;
    const startsAt = new Date(Date.now() - 5 * 60 * 1000).toISOString(); // Active immediately
    const endsAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();

    setLoading(true);
    try {
      const session = await eventSyncApi.authenticateHost(hostEmail.trim(), hostName.trim());
      const created = await eventSyncApi.createEvent(session.token, {
        title: title.trim(),
        startsAt,
        endsAt,
        maxStorageBytes,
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
        Define the active time window. Guests only sync photos and videos captured inside this window.
      </Text>

      <Text style={styles.label}>Host Email</Text>
      <TextInput
        style={styles.input}
        value={hostEmail}
        onChangeText={setHostEmail}
        autoCapitalize="none"
        keyboardType="email-address"
        placeholder="you@domain.com"
      />

      <Text style={styles.label}>Host Name</Text>
      <TextInput
        style={styles.input}
        value={hostName}
        onChangeText={setHostName}
        placeholder="Your name"
      />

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

      <TouchableOpacity style={styles.button} onPress={handleCreate} disabled={loading}>
        {loading ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={styles.buttonText}>Create Event & Generate QR</Text>
        )}
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, backgroundColor: '#F8FAFC', flexGrow: 1 },
  heading: { fontSize: 26, fontWeight: '700', color: '#0F172A', marginBottom: 6 },
  subtitle: { fontSize: 14, color: '#475569', marginBottom: 20, lineHeight: 20 },
  label: { fontSize: 13, fontWeight: '600', color: '#334155', marginBottom: 6, marginTop: 12 },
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
  row: { flexDirection: 'row', gap: 12 },
  half: { flex: 1 },
  button: {
    marginTop: 28,
    backgroundColor: '#2563EB',
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
  },
  buttonText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
});
