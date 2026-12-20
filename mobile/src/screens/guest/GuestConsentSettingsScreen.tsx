import React, { useEffect, useState } from 'react';
import { View, Text, Switch, TouchableOpacity, StyleSheet, ScrollView } from 'react-native';
import { mobileSyncEngine } from '../../services/mediaWatcher';
import type { GuestSession, GuestSyncSettings } from '../../types';

interface Props {
  session: GuestSession;
  onContinue: () => void;
}

export function GuestConsentSettingsScreen({ session, onContinue }: Props) {
  const [settings, setSettings] = useState<GuestSyncSettings>(mobileSyncEngine.getSettings());

  useEffect(() => {
    return mobileSyncEngine.subscribe((_queue, nextSettings) => {
      setSettings(nextSettings);
    });
  }, []);

  async function toggleSetting<K extends keyof GuestSyncSettings>(key: K, value: GuestSyncSettings[K]) {
    const updated = await mobileSyncEngine.updateSettings({ [key]: value });
    setSettings(updated);
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.badge}>JOINED AS {session.participant.display_name.toUpperCase()}</Text>
      <Text style={styles.title}>{session.event.title}</Text>

      <View style={styles.windowBox}>
        <Text style={styles.windowTitle}>Privacy Boundary: Active Event Window</Text>
        <Text style={styles.windowText}>
          Starts: {new Date(session.event.starts_at).toLocaleString()}
        </Text>
        <Text style={styles.windowText}>
          Ends: {new Date(session.event.ends_at).toLocaleString()}
        </Text>
        <Text style={styles.windowNote}>
          EventSync never uploads photos taken before or after this window. You can pause sync or exclude any shot before it uploads.
        </Text>
      </View>

      <View style={styles.settingRow}>
        <View style={styles.settingText}>
          <Text style={styles.settingTitle}>Pause Sync (1-Tap)</Text>
          <Text style={styles.settingSub}>Temporarily hold all background uploads</Text>
        </View>
        <Switch
          value={settings.syncPaused}
          onValueChange={(v) => toggleSetting('syncPaused', v)}
        />
      </View>

      <View style={styles.settingRow}>
        <View style={styles.settingText}>
          <Text style={styles.settingTitle}>Wi-Fi Only for Large Videos</Text>
          <Text style={styles.settingSub}>Defers videos over 15 MB until Wi-Fi is available</Text>
        </View>
        <Switch
          value={settings.wifiOnlyLargeVideos}
          onValueChange={(v) => toggleSetting('wifiOnlyLargeVideos', v)}
        />
      </View>

      <View style={styles.settingRow}>
        <View style={styles.settingText}>
          <Text style={styles.settingTitle}>Auto-Watch Camera Roll</Text>
          <Text style={styles.settingSub}>Detect new photos captured inside the event window</Text>
        </View>
        <Switch
          value={settings.autoWatchCameraRoll}
          onValueChange={(v) => toggleSetting('autoWatchCameraRoll', v)}
        />
      </View>

      <TouchableOpacity style={styles.continueBtn} onPress={onContinue}>
        <Text style={styles.continueText}>Agree & Start Capturing</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, backgroundColor: '#F8FAFC', flexGrow: 1 },
  badge: { fontSize: 11, fontWeight: '700', color: '#2563EB', letterSpacing: 1.2 },
  title: { fontSize: 26, fontWeight: '800', color: '#0F172A', marginTop: 4, marginBottom: 16 },
  windowBox: {
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    borderRadius: 12,
    padding: 16,
    marginBottom: 20,
  },
  windowTitle: { fontSize: 14, fontWeight: '700', color: '#1E3A8A', marginBottom: 6 },
  windowText: { fontSize: 13, color: '#1E40AF', marginBottom: 2 },
  windowNote: { fontSize: 12, color: '#3B82F6', marginTop: 8, lineHeight: 18 },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 12,
  },
  settingText: { flex: 1, paddingRight: 12 },
  settingTitle: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  settingSub: { fontSize: 12, color: '#64748B', marginTop: 2 },
  continueBtn: {
    marginTop: 18,
    backgroundColor: '#2563EB',
    paddingVertical: 15,
    borderRadius: 12,
    alignItems: 'center',
  },
  continueText: { color: '#FFFFFF', fontWeight: '700', fontSize: 16 },
});
