import React, { useEffect, useState } from 'react';
import { Alert, View, Text, FlatList, TouchableOpacity, StyleSheet } from 'react-native';
import { mobileSyncEngine } from '../../services/mediaWatcher';
import { toggleSyncPausedForSession } from '../../services/foregroundSyncService';
import type { GuestSession, GuestSyncSettings, UploadQueueItem } from '../../types';

interface Props {
  session: GuestSession;
  onSyncRoll?: () => void;
}

const STATUS_COLORS: Record<string, string> = {
  completed: '#16A34A',
  duplicate: '#0EA5E9',
  uploading: '#2563EB',
  queued: '#64748B',
  waiting_wifi: '#D97706',
  failed: '#DC2626',
  excluded: '#94A3B8',
  rejected: '#475569',
  cancelled: '#94A3B8',
};

const TERMINAL_STATUSES = new Set(['completed', 'duplicate', 'excluded', 'rejected', 'cancelled']);

export function GuestUploadQueueScreen({ session, onSyncRoll }: Props) {
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [settings, setSettings] = useState<GuestSyncSettings>(mobileSyncEngine.getSettings());

  useEffect(() => {
    return mobileSyncEngine.subscribe((q, s) => {
      setQueue(q.filter((item) => item.eventId === session.event.id));
      setSettings(s);
    });
  }, [session.event.id]);

  async function handleSyncNow() {
    await mobileSyncEngine.processQueue({ token: session.token, eventId: session.event.id });
  }

  async function handleTogglePause() {
    await toggleSyncPausedForSession(session, !settings.syncPaused);
  }

  return (
    <View style={styles.container}>
      <View style={styles.actionRow}>
        <TouchableOpacity style={styles.primaryPillBtn} onPress={handleSyncNow}>
          <Text style={styles.primaryPillText}>Sync Queue Now</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.pillBtn} onPress={handleTogglePause}>
          <Text style={styles.pillText}>{settings.syncPaused ? 'Resume Sync' : 'Pause Sync'}</Text>
        </TouchableOpacity>
        {onSyncRoll && (
          <TouchableOpacity style={styles.pillBtn} onPress={onSyncRoll}>
            <Text style={styles.pillText}>Scan Roll</Text>
          </TouchableOpacity>
        )}
      </View>

      <Text style={styles.sub}>
        {settings.syncPaused
          ? 'Sync paused — device camera photos taken now will not upload.'
          : settings.autoWatchCameraRoll ? 'Watching the Camera album. Reopen the app to catch up after sleep.'
          : 'Auto-Watch is off. Scan Roll queues eligible Camera files.'}
      </Text>

      <FlatList
        data={queue}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          <Text style={styles.empty}>
            No media queued yet. Photos taken in your device&apos;s Camera app during the event window will appear here.
          </Text>
        }
        renderItem={({ item }) => {
          const isTerminal = TERMINAL_STATUSES.has(item.status);
          return (
            <View style={styles.itemCard}>
              <View style={styles.itemTop}>
                <Text style={styles.filename} numberOfLines={1}>
                  {item.filename}
                </Text>
                <Text style={[styles.statusBadge, { color: STATUS_COLORS[item.status] || '#334155' }]}>
                  {item.status.toUpperCase()}
                </Text>
              </View>

              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${Math.round(item.progress * 100)}%` }]} />
              </View>

              <View style={styles.itemMeta}>
                <Text style={styles.metaText}>
                  {(item.sizeBytes / (1024 * 1024)).toFixed(2)} MB • Attempts: {item.attempts}
                </Text>
                <View style={styles.itemActions}>
                  {item.status === 'failed' && (
                    <TouchableOpacity
                      onPress={async () => {
                        await mobileSyncEngine.retryItem(item.id);
                        mobileSyncEngine.processQueue({ token: session.token, eventId: session.event.id });
                      }}
                    >
                      <Text style={styles.retryLink}>Retry</Text>
                    </TouchableOpacity>
                  )}
                  {!isTerminal && (
                    <TouchableOpacity onPress={async () => {
                      try {
                        if (!(await mobileSyncEngine.excludeItem(item.id))) {
                          Alert.alert('Too late to exclude', 'Confirmation has started or this file has already finished. Check your album.');
                        }
                      } catch { Alert.alert('Could not save exclusion', 'Pause sync and check available phone storage.'); }
                    }}>
                      <Text style={styles.excludeLink}>Exclude</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>

              {item.lastError ? <Text style={styles.errorText}>{item.lastError}</Text> : null}
            </View>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 14, backgroundColor: '#F8FAFC' },
  sub: { fontSize: 12, color: '#64748B', marginBottom: 12 },
  actionRow: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  primaryPillBtn: { flex: 1, backgroundColor: '#2563EB', paddingVertical: 10, borderRadius: 10, alignItems: 'center' },
  primaryPillText: { color: '#FFFFFF', fontWeight: '700', fontSize: 12 },
  pillBtn: { flex: 1, backgroundColor: '#E2E8F0', paddingVertical: 10, borderRadius: 10, alignItems: 'center' },
  pillText: { color: '#0F172A', fontWeight: '700', fontSize: 12 },
  empty: { textAlign: 'center', color: '#64748B', marginTop: 48, paddingHorizontal: 20, lineHeight: 20 },
  itemCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  itemTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  filename: { fontWeight: '700', fontSize: 14, color: '#0F172A', flex: 1, marginRight: 8 },
  statusBadge: { fontSize: 11, fontWeight: '800' },
  progressTrack: { height: 6, backgroundColor: '#E2E8F0', borderRadius: 3, overflow: 'hidden', marginBottom: 8 },
  progressFill: { height: '100%', backgroundColor: '#2563EB' },
  itemMeta: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  metaText: { fontSize: 12, color: '#64748B' },
  itemActions: { flexDirection: 'row', gap: 14 },
  retryLink: { fontSize: 12, fontWeight: '700', color: '#2563EB' },
  excludeLink: { fontSize: 12, fontWeight: '700', color: '#DC2626' },
  errorText: { marginTop: 6, fontSize: 11, color: '#DC2626' },
});
