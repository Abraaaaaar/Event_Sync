import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  Image,
  TouchableOpacity,
  StyleSheet,
  Alert,
  RefreshControl,
  Modal,
} from 'react-native';
import { ApiError, eventSyncApi } from '../services/api';
import { mobileSyncEngine } from '../services/mediaWatcher';
import { useAutoRevalidate } from '../hooks/useAutoRevalidate';
import type { MediaAsset } from '../types';

interface Props {
  token: string;
  eventId: string;
  albumId?: string;
  title: string;
  mode: 'host' | 'guest_own' | 'guest_other';
  isArchived?: boolean;
  embedded?: boolean;
  onBack?: () => void;
  onGalleryRestricted?: () => void;
}

export function AlbumMediaScreen({
  token,
  eventId,
  albumId,
  title,
  mode,
  isArchived = false,
  embedded = false,
  onBack,
  onGalleryRestricted,
}: Props) {
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [selectedItem, setSelectedItem] = useState<MediaAsset | null>(null);

  const onGalleryRestrictedRef = useRef(onGalleryRestricted);
  onGalleryRestrictedRef.current = onGalleryRestricted;
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const fetchMedia = useCallback(
    async ({ manual }: { manual: boolean }) => {
      try {
        if (mode === 'guest_own') {
          const res = await eventSyncApi.getMyAlbum(token);
          if (isMountedRef.current) setMedia(res.media);
        } else if (albumId) {
          const res = await eventSyncApi.listAlbumMedia(token, eventId, albumId);
          if (isMountedRef.current) setMedia(res.media);
        }
      } catch (err: any) {
        if (err instanceof ApiError && err.code === 'GALLERY_RESTRICTED') {
          onGalleryRestrictedRef.current?.();
          return;
        }
        if (manual && isMountedRef.current) {
          Alert.alert('Load Error', err?.message || 'Could not load album media.');
        }
        throw err;
      }
    },
    [token, eventId, albumId, mode]
  );

  const { refreshing, onManualRefresh, triggerSilentRefresh } = useAutoRevalidate({
    enabled: true,
    fetcher: fetchMedia,
    intervalMs: 12_000,
    maxBackoffMs: 60_000,
    resetKey: `${token}:${eventId}:${albumId || mode}`,
  });

  // Event-driven invalidation: immediately refresh My Album when a local upload completes
  const prevCompletedRef = useRef(-1);
  useEffect(() => {
    if (mode !== 'guest_own') return;
    return mobileSyncEngine.subscribe((q) => {
      const done = q.filter(
        (item) => item.eventId === eventId && (item.status === 'completed' || item.status === 'duplicate')
      ).length;
      if (prevCompletedRef.current >= 0 && done > prevCompletedRef.current) {
        triggerSilentRefresh(true);
      }
      prevCompletedRef.current = done;
    });
  }, [mode, eventId, triggerSilentRefresh]);

  async function handleToggleFeature(item: MediaAsset) {
    try {
      const next = !item.featured;
      await eventSyncApi.setMediaFeatured(token, eventId, item.id, next);
      setMedia((prev) =>
        prev.map((m) => (m.id === item.id ? { ...m, featured: next, featured_at: next ? new Date().toISOString() : null } : m))
      );
      setSelectedItem(null);
    } catch (err: any) {
      Alert.alert('Action Failed', err?.message || 'Could not update Highlights.');
    }
  }

  async function handleToggleHide(item: MediaAsset) {
    try {
      const nextStatus = item.moderation_status === 'hidden' ? 'approved' : 'hidden';
      await eventSyncApi.setMediaModeration(token, eventId, item.id, nextStatus);
      setMedia((prev) =>
        prev.map((m) =>
          m.id === item.id
            ? {
                ...m,
                moderation_status: nextStatus,
                featured: nextStatus === 'hidden' ? false : m.featured,
              }
            : m
        )
      );
      setSelectedItem(null);
    } catch (err: any) {
      Alert.alert('Moderation Failed', err?.message || 'Could not update visibility.');
    }
  }

  function handleDelete(item: MediaAsset) {
    Alert.alert('Delete Photo', `Permanently delete "${item.original_filename}"?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            const result = await eventSyncApi.deleteEventMedia(token, eventId, item.id);
            if (result.cleanupFailedCount) Alert.alert('Removal incomplete', 'The item is hidden. The server will retry removing the stored copy. Check with the operator.');
            setMedia((prev) => prev.filter((m) => m.id !== item.id));
            setSelectedItem(null);
          } catch (err: any) {
            Alert.alert('Delete Failed', err?.message || 'Try again.');
          }
        },
      },
    ]);
  }

  return (
    <View style={styles.container}>
      {!embedded && (
        <View style={styles.header}>
          {onBack ? (
            <TouchableOpacity onPress={onBack} style={styles.backBtn}>
              <Text style={styles.backText}>← Back</Text>
            </TouchableOpacity>
          ) : null}
          <View style={{ flex: 1 }}>
            <Text style={styles.title} numberOfLines={1}>
              {title}
            </Text>
            <Text style={styles.sub}>{media.length} item(s)</Text>
          </View>
        </View>
      )}

      <FlatList
        data={media}
        keyExtractor={(item) => item.id}
        numColumns={3}
        columnWrapperStyle={styles.gridRow}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onManualRefresh} />}
        ListEmptyComponent={<Text style={styles.empty}>No media in this album yet.</Text>}
        renderItem={({ item }) => {
          const isHidden = item.moderation_status === 'hidden';
          return (
            <TouchableOpacity
              style={[styles.tile, isHidden && styles.tileHidden]}
              onPress={() => setSelectedItem(item)}
              onLongPress={() => setSelectedItem(item)}
            >
              {item.thumbnailUrl && item.mime_type.startsWith('image/') ? (
                <Image source={{ uri: item.thumbnailUrl }} style={styles.thumb} />
              ) : (
                <View style={[styles.thumb, styles.videoBox]}>
                  <Text style={styles.videoText}>VIDEO</Text>
                </View>
              )}
              {item.featured && (
                <View style={styles.starBadge}>
                  <Text style={styles.starText}>★</Text>
                </View>
              )}
              {isHidden && (
                <View style={styles.hiddenBadge}>
                  <Text style={styles.hiddenText}>Hidden</Text>
                </View>
              )}
            </TouchableOpacity>
          );
        }}
      />

      <Modal visible={Boolean(selectedItem)} transparent animationType="fade" onRequestClose={() => setSelectedItem(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            {selectedItem?.downloadUrl && selectedItem.mime_type.startsWith('image/') ? (
              <Image source={{ uri: selectedItem.downloadUrl }} style={styles.previewImage} resizeMode="contain" />
            ) : (
              <View style={[styles.previewImage, styles.videoBox]}>
                <Text style={styles.videoText}>{selectedItem?.original_filename}</Text>
              </View>
            )}
            <Text style={styles.modalFilename} numberOfLines={1}>
              {selectedItem?.original_filename}
            </Text>
            <Text style={styles.modalMeta}>
              {selectedItem?.captured_at ? new Date(selectedItem.captured_at).toLocaleString() : ''}
              {selectedItem?.moderation_status === 'hidden' ? ' • Hidden by host' : ''}
              {selectedItem?.featured ? ' • ★ In Highlights' : ''}
            </Text>

            {mode === 'host' && !isArchived && selectedItem && (
              <View style={styles.actionStack}>
                {selectedItem.moderation_status === 'approved' && (
                  <TouchableOpacity
                    style={styles.actionBtn}
                    onPress={() => handleToggleFeature(selectedItem)}
                  >
                    <Text style={styles.actionBtnText}>
                      {selectedItem.featured ? 'Remove from Highlights' : '★ Add to Highlights'}
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={() => handleToggleHide(selectedItem)}
                >
                  <Text style={styles.secondaryBtnText}>
                    {selectedItem.moderation_status === 'hidden' ? 'Unhide Photo' : 'Hide from Guests'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.dangerBtn}
                  onPress={() => handleDelete(selectedItem)}
                >
                  <Text style={styles.dangerBtnText}>Delete Permanently</Text>
                </TouchableOpacity>
              </View>
            )}

            <TouchableOpacity style={styles.closeBtn} onPress={() => setSelectedItem(null)}>
              <Text style={styles.closeBtnText}>Close</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderColor: '#E2E8F0',
  },
  backBtn: { paddingRight: 12, paddingVertical: 4 },
  backText: { color: '#2563EB', fontWeight: '700', fontSize: 15 },
  title: { fontSize: 17, fontWeight: '800', color: '#0F172A' },
  sub: { fontSize: 12, color: '#64748B' },
  gridRow: { gap: 4, paddingHorizontal: 4, marginTop: 4 },
  tile: { flex: 1 / 3, aspectRatio: 1, backgroundColor: '#E2E8F0', borderRadius: 6, overflow: 'hidden' },
  tileHidden: { opacity: 0.45 },
  thumb: { width: '100%', height: '100%' },
  videoBox: { backgroundColor: '#1E293B', alignItems: 'center', justifyContent: 'center' },
  videoText: { color: '#F8FAFC', fontWeight: '700', fontSize: 11 },
  starBadge: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: '#F59E0B',
    borderRadius: 10,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  starText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  hiddenBadge: {
    position: 'absolute',
    bottom: 4,
    left: 4,
    backgroundColor: 'rgba(15,23,42,0.8)',
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  hiddenText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  empty: { textAlign: 'center', color: '#64748B', marginTop: 56, fontSize: 14 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.8)',
    justifyContent: 'center',
    padding: 18,
  },
  modalCard: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 16 },
  previewImage: { width: '100%', height: 280, borderRadius: 10, backgroundColor: '#0F172A', marginBottom: 12 },
  modalFilename: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  modalMeta: { fontSize: 12, color: '#64748B', marginTop: 2, marginBottom: 14 },
  actionStack: { gap: 8, marginBottom: 10 },
  actionBtn: { backgroundColor: '#2563EB', paddingVertical: 12, borderRadius: 10, alignItems: 'center' },
  actionBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  secondaryBtn: { backgroundColor: '#E2E8F0', paddingVertical: 12, borderRadius: 10, alignItems: 'center' },
  secondaryBtnText: { color: '#0F172A', fontWeight: '700', fontSize: 14 },
  dangerBtn: { backgroundColor: '#FEE2E2', paddingVertical: 12, borderRadius: 10, alignItems: 'center' },
  dangerBtnText: { color: '#DC2626', fontWeight: '700', fontSize: 14 },
  closeBtn: { paddingVertical: 10, alignItems: 'center' },
  closeBtnText: { color: '#475569', fontWeight: '700', fontSize: 14 },
});
