import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  Switch,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Modal,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { mobileSyncEngine } from '../../services/mediaWatcher';
import { toggleSyncPausedForSession } from '../../services/foregroundSyncService';
import { executeGuestLeave } from '../../services/sessionLifecycle';
import type { GuestSession, GuestSyncSettings, UploadQueueItem } from '../../types';

interface Props {
  session: GuestSession;
  isOnboarding?: boolean;
  onContinue: () => void;
  onLeftEvent: () => void;
}

export function GuestConsentSettingsScreen({ session, isOnboarding = false, onContinue, onLeftEvent }: Props) {
  const [settings, setSettings] = useState<GuestSyncSettings>(mobileSyncEngine.getSettings());
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [leaveModalOpen, setLeaveModalOpen] = useState(false);
  const [withdrawUploads, setWithdrawUploads] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    return mobileSyncEngine.subscribe((q, nextSettings) => {
      setQueue(q.filter((item) => item.eventId === session.event.id));
      setSettings(nextSettings);
    });
  }, [session.event.id]);

  async function toggleSetting<K extends keyof GuestSyncSettings>(key: K, value: GuestSyncSettings[K]) {
    if (key === 'syncPaused') {
      if (isOnboarding) await mobileSyncEngine.setSyncPaused(Boolean(value), session.event.id);
      else await toggleSyncPausedForSession(session, Boolean(value));
      return;
    }
    const updated = await mobileSyncEngine.updateSettings({ [key]: value });
    setSettings(updated);
  }

  const pendingCount = queue.filter((q) => ['queued', 'uploading', 'waiting_wifi'].includes(q.status)).length;
  const uploadedCount = session.guestAlbum?.media_count ?? queue.filter((q) => q.status === 'completed').length;
  const phase = session.event.upload_phase || 'open';
  const canWithdraw = Boolean(session.event.allow_guest_withdraw_on_leave) && (phase === 'open' || phase === 'flush');

  async function handleConfirmLeave() {
    setLeaving(true);
    try {
      const retention = canWithdraw && withdrawUploads ? 'withdraw' : 'keep';
      const res = await executeGuestLeave(session, retention, !isOnboarding);
      if (!res.ok) {
        Alert.alert('Could Not Leave', res.error || 'Please try again.');
        return;
      }
      setLeaveModalOpen(false);
      Alert.alert(
        'Left Event',
        res.offlineQueued
          ? `Sync stopped on this phone. We'll notify "${session.event.title}" once you're back online.`
          : `You left "${session.event.title}".`
      );
      onLeftEvent();
    } catch {
      Alert.alert('Could Not Leave', 'Check your connection and phone storage, then try again.');
    } finally {
      setLeaving(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.badge}>JOINED AS {session.participant.display_name.toUpperCase()}</Text>
      <Text style={styles.title}>{session.event.title}</Text>

      <View style={styles.windowBox}>
        <Text style={styles.windowTitle}>Privacy Boundary: Active Event Window</Text>
        <Text style={styles.windowText}>Starts: {new Date(session.event.starts_at).toLocaleString()}</Text>
        <Text style={styles.windowText}>Ends: {new Date(session.event.effective_end || session.event.ends_at).toLocaleString()}</Text>
        <Text style={styles.windowNote}>
          After you agree, Auto-Watch shares eligible files from the Camera album using the
          capture time reported by your phone. Files copied into Camera can also qualify.
          Other albums are skipped. Turn off Auto-Watch to scan manually. Reopen EventSync
          if Android suspends it. Pause stops transfers where possible. Files already
          confirming may finish.
        </Text>
      </View>

      <View style={styles.infoRow}>
        <Text style={styles.settingTitle}>Event Gallery Access</Text>
        <Text style={styles.settingSub}>
          {session.event.allow_guest_view_main_gallery
            ? 'Shared: you can browse the Event Gallery (all approved albums & Highlights)'
            : 'Private: you see only your own album and upload queue'}
        </Text>
      </View>

      <View style={styles.settingRow}>
        <View style={styles.settingText}>
          <Text style={styles.settingTitle}>Pause Sync (1-Tap)</Text>
          <Text style={styles.settingSub}>Temporarily hold all background uploads</Text>
        </View>
        <Switch value={settings.syncPaused} onValueChange={(v) => toggleSetting('syncPaused', v)} />
      </View>

      <View style={styles.settingRow}>
        <View style={styles.settingText}>
          <Text style={styles.settingTitle}>Wi-Fi Only for Large Videos</Text>
          <Text style={styles.settingSub}>Defers videos over 15 MB until Wi-Fi is available</Text>
        </View>
        <Switch value={settings.wifiOnlyLargeVideos} onValueChange={(v) => toggleSetting('wifiOnlyLargeVideos', v)} />
      </View>

      <View style={styles.settingRow}>
        <View style={styles.settingText}>
          <Text style={styles.settingTitle}>Auto-Watch Camera Roll</Text>
          <Text style={styles.settingSub}>Detect new photos captured inside the event window</Text>
        </View>
        <Switch value={settings.autoWatchCameraRoll} onValueChange={(v) => toggleSetting('autoWatchCameraRoll', v)} />
      </View>

      <TouchableOpacity style={styles.continueBtn} disabled={leaving} onPress={onContinue}>
        <Text style={styles.continueText}>{isOnboarding ? 'Agree & Open Event Manager' : 'Back to Event Manager'}</Text>
      </TouchableOpacity>

      {isOnboarding ? (
        <TouchableOpacity style={styles.leaveBtn} disabled={leaving} onPress={() => setLeaveModalOpen(true)}>
          <Text style={styles.leaveBtnText}>Decline &amp; Leave Event</Text>
        </TouchableOpacity>
      ) : (
        <View style={styles.dangerZone}>
          <TouchableOpacity style={styles.leaveBtn} onPress={() => setLeaveModalOpen(true)}>
            <Text style={styles.leaveBtnText}>
              {phase === 'closed' ? 'Remove Event from This Phone' : 'Leave Event'}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      <Modal
        visible={leaveModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!leaving) setLeaveModalOpen(false);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Leave &quot;{session.event.title}&quot;?</Text>
            <Text style={styles.modalBullet}>
              • Sync stops immediately on this phone. {pendingCount} pending photo(s) will be cancelled.
            </Text>
            <Text style={styles.modalBullet}>
              • Your {uploadedCount} uploaded photo(s) stay in the host&apos;s event album by default.
            </Text>
            <Text style={styles.modalBullet}>
              • To rejoin later, you must scan the QR code again. Photos taken while away will not upload.
            </Text>

            {canWithdraw && uploadedCount > 0 && (
              <TouchableOpacity
                style={styles.withdrawRow}
                onPress={() => setWithdrawUploads((w) => !w)}
              >
                <Text style={styles.withdrawText}>
                  {withdrawUploads ? '☑ ' : '☐ '}Also remove my {uploadedCount} uploaded photo(s) from the event
                </Text>
                <Text style={styles.withdrawNote}>Photos the host already exported cannot be recalled.</Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity style={styles.confirmLeaveBtn} onPress={handleConfirmLeave} disabled={leaving}>
              {leaving ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.confirmLeaveText}>Leave Event</Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.cancelModalBtn}
              onPress={() => setLeaveModalOpen(false)}
              disabled={leaving}
            >
              <Text style={styles.cancelModalText}>Stay</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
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
    marginBottom: 14,
  },
  windowTitle: { fontSize: 14, fontWeight: '700', color: '#1E3A8A', marginBottom: 6 },
  windowText: { fontSize: 13, color: '#1E40AF', marginBottom: 2 },
  windowNote: { fontSize: 12, color: '#3B82F6', marginTop: 8, lineHeight: 18 },
  infoRow: {
    backgroundColor: '#FFFFFF',
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 12,
  },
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
    marginTop: 14,
    backgroundColor: '#2563EB',
    paddingVertical: 15,
    borderRadius: 12,
    alignItems: 'center',
  },
  continueText: { color: '#FFFFFF', fontWeight: '700', fontSize: 16 },
  dangerZone: { marginTop: 24, paddingTop: 18, borderTopWidth: 1, borderColor: '#E2E8F0' },
  leaveBtn: {
    borderWidth: 1.5,
    borderColor: '#DC2626',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  leaveBtnText: { color: '#DC2626', fontWeight: '700', fontSize: 15 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.75)', justifyContent: 'center', padding: 20 },
  modalCard: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 18 },
  modalTitle: { fontSize: 19, fontWeight: '800', color: '#0F172A', marginBottom: 10 },
  modalBullet: { fontSize: 13, color: '#334155', lineHeight: 19, marginBottom: 6 },
  withdrawRow: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 10,
    padding: 12,
    marginTop: 8,
    marginBottom: 12,
  },
  withdrawText: { fontSize: 13, fontWeight: '700', color: '#991B1B' },
  withdrawNote: { fontSize: 11, color: '#B91C1C', marginTop: 4 },
  confirmLeaveBtn: {
    marginTop: 10,
    backgroundColor: '#DC2626',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  confirmLeaveText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  cancelModalBtn: { paddingVertical: 12, alignItems: 'center', marginTop: 4 },
  cancelModalText: { color: '#475569', fontWeight: '700', fontSize: 14 },
});
