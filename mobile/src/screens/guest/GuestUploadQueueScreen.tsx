import React, { useEffect, useState } from 'react';
import { View, Text, FlatList, TouchableOpacity, StyleSheet } from 'react-native';
import { mobileSyncEngine } from '../../services/mediaWatcher';
import type { GuestSession, GuestSyncSettings, UploadQueueItem } from '../../types';

interface Props {
  session: GuestSession;
  onBackToCapture?: () => void;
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

export function GuestUploadQueueScreen({ session, onBackToCapture }: Props) {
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
    const next = await mobileSyncEngine.setSyncPaused(!settings.syncPaused, session.event.id);
    if (!next.syncPaused) {
      mobileSyncEngine.processQueue({ token: session.token, eventId: session.event.id });
    }
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View>
          <Text style={styles.heading}>Upload Queue</Text>
          <Text style={styles.sub}>
            {settings.syncPaused ? 'Paused — no files uploading' : 'Auto-retrying with exponential backoff'}
          </Text>
        </View>
        <TouchableOpacity style={styles.syncBtn} onPress={handleSyncNow}>
          <Text style={styles.syncBtnText}>Sync Now</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.actionRow}>
        <TouchableOpacity style={styles.pillBtn} onPress={handleTogglePause}>
          <Text style={styles.pillText}>{settings.syncPaused ? 'Resume Sync' : 'Pause Sync'}</Text>
        </TouchableOpacity>
        {onBackToCapture && (
          <TouchableOpacity style={styles.pillBtn} onPress={onBackToCapture}>
            <Text style={styles.pillText}>Back to Camera</Text>
          </TouchableOpacity>
        )}
      </View>

      <FlatList
        data={queue}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={<Text style={styles.empty}>No media queued yet.</Text>}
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
                  {(item.status === 'failed' || item.status === 'waiting_wifi') && (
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
                    <TouchableOpacity onPress={() => mobileSyncEngine.excludeItem(item.id)}>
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
  container: { flex: 1, padding: 16, backgroundColor: '#F8FAFC' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  heading: { fontSize: 22, fontWeight: '800', color: '#0F172A' },
  sub: { fontSize: 12, color: '#64748B', marginTop: 2 },
  syncBtn: { backgroundColor: '#2563EB', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10 },
  syncBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  actionRow: { flexDirection: 'row', gap: 10, marginBottom: 14 },
  pillBtn: { flex: 1, backgroundColor: '#E2E8F0', paddingVertical: 10, borderRadius: 10, alignItems: 'center' },
  pillText: { color: '#0F172A', fontWeight: '700', fontSize: 13 },
  empty: { textAlign: 'center', color: '#64748B', marginTop: 48 },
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
