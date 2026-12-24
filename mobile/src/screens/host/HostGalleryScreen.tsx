import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  Image,
  TouchableOpacity,
  StyleSheet,
  Alert,
  Linking,
  RefreshControl,
} from 'react-native';
import { eventSyncApi } from '../../services/api';
import type { EventRecord, MediaAsset } from '../../types';

interface Props {
  token: string;
  event: EventRecord;
  onShowQr: () => void;
}

export function HostGalleryScreen({ token, event, onShowQr }: Props) {
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [usedBytes, setUsedBytes] = useState(event.used_storage_bytes || 0);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);

  const loadMedia = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await eventSyncApi.listEventMedia(token, event.id);
      setMedia(res.media);
      setUsedBytes(res.event.used_storage_bytes || 0);
    } catch (err: any) {
      Alert.alert('Refresh Error', err?.message || 'Could not load event gallery.');
    } finally {
      setRefreshing(false);
    }
  }, [token, event.id]);

  useEffect(() => {
    loadMedia();
    const timer = setInterval(loadMedia, 15000);
    return () => clearInterval(timer);
  }, [loadMedia]);

  async function handleDelete(item: MediaAsset) {
    Alert.alert('Remove Media', `Delete "${item.original_filename}" from this event?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            const result = await eventSyncApi.deleteEventMedia(token, event.id, item.id);
            if (result.cleanupFailedCount) Alert.alert('Removal incomplete', 'The item is hidden. The server will retry removing the stored copy. Check with the operator.');
            setMedia((prev) => prev.filter((m) => m.id !== item.id));
          } catch (err: any) {
            Alert.alert('Delete Failed', err?.message || 'Try again.');
          }
        },
      },
    ]);
  }

  async function handleExportAll() {
    setExporting(true);
    try {
      const res = await eventSyncApi.exportEventZip(token, event.id);
      if (res.downloadUrl) {
        Alert.alert(
          'Export Ready',
          `Packaged ${res.fileCount} original file(s) into a ZIP archive.`,
          [
            { text: 'Close', style: 'cancel' },
            { text: 'Download ZIP', onPress: () => Linking.openURL(res.downloadUrl!) },
          ]
        );
      } else {
        Alert.alert('Export Manifest Ready', `${res.fileCount} files prepared for download.`);
      }
    } catch (err: any) {
      Alert.alert('Export Failed', err?.message || 'No media available to export.');
    } finally {
      setExporting(false);
    }
  }

  const usedMb = (usedBytes / (1024 * 1024)).toFixed(1);
  const quotaMb = (event.max_storage_bytes / (1024 * 1024)).toFixed(0);

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>{event.title}</Text>
          <Text style={styles.meta}>
            {media.length} items • {usedMb} / {quotaMb} MB used
          </Text>
        </View>
        <TouchableOpacity style={styles.qrChip} onPress={onShowQr}>
          <Text style={styles.qrChipText}>QR: {event.invite_code}</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={media}
        keyExtractor={(item) => item.id}
        numColumns={2}
        columnWrapperStyle={styles.gridRow}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={loadMedia} />}
        ListEmptyComponent={
          <Text style={styles.empty}>No guest media synced yet. Share the QR code to start collecting.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.card}>
            {item.thumbnailUrl && item.mime_type.startsWith('image/') ? (
              <Image source={{ uri: item.thumbnailUrl }} style={styles.thumb} />
            ) : (
              <View style={[styles.thumb, styles.videoPlaceholder]}>
                <Text style={styles.videoBadge}>VIDEO</Text>
              </View>
            )}
            <View style={styles.cardFooter}>
              <Text style={styles.contributor} numberOfLines={1}>
                {item.contributor_name || 'Guest'}
              </Text>
              <TouchableOpacity onPress={() => handleDelete(item)}>
                <Text style={styles.deleteText}>Delete</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
      />

      <TouchableOpacity
        style={[styles.exportBtn, (exporting || media.length === 0) && styles.exportBtnDisabled]}
        onPress={handleExportAll}
        disabled={exporting || media.length === 0}
      >
        <Text style={styles.exportBtnText}>
          {exporting ? 'Building ZIP Archive...' : `Export All Originals (${media.length})`}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC', padding: 16 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  title: { fontSize: 20, fontWeight: '700', color: '#0F172A' },
  meta: { fontSize: 12, color: '#64748B', marginTop: 2 },
  qrChip: { backgroundColor: '#DBEAFE', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  qrChipText: { color: '#1D4ED8', fontWeight: '700', fontSize: 12 },
  gridRow: { gap: 10, marginBottom: 10 },
  card: { flex: 1, backgroundColor: '#FFFFFF', borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: '#E2E8F0' },
  thumb: { width: '100%', height: 140, backgroundColor: '#E2E8F0' },
  videoPlaceholder: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#1E293B' },
  videoBadge: { color: '#F8FAFC', fontWeight: '700', letterSpacing: 1 },
  cardFooter: { flexDirection: 'row', justifyContent: 'space-between', padding: 8, alignItems: 'center' },
  contributor: { fontSize: 12, color: '#334155', flex: 1, marginRight: 6 },
  deleteText: { fontSize: 12, color: '#DC2626', fontWeight: '700' },
  empty: { textAlign: 'center', color: '#64748B', marginTop: 60, fontSize: 14, paddingHorizontal: 24 },
  exportBtn: { backgroundColor: '#0F172A', paddingVertical: 15, borderRadius: 12, alignItems: 'center', marginTop: 10 },
  exportBtnDisabled: { opacity: 0.45 },
  exportBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
});
