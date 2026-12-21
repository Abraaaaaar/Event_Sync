import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  FlatList,
  Image,
  RefreshControl,
  Alert,
} from 'react-native';
import { ApiError, eventSyncApi } from '../../services/api';
import { mobileSyncEngine } from '../../services/mediaWatcher';
import { GuestCaptureScreen } from './GuestCaptureScreen';
import { GuestUploadQueueScreen } from './GuestUploadQueueScreen';
import { AlbumMediaScreen } from '../AlbumMediaScreen';
import type { GuestAlbumSummary, GuestSession, MediaAsset } from '../../types';

type GuestTab = 'camera' | 'my_album' | 'event_gallery' | 'queue';

interface Props {
  session: GuestSession;
  onSessionUpdated: (next: GuestSession) => void;
  onOpenSettings: () => void;
  onSessionRevoked: (message: string) => void;
}

export function GuestEventHomeScreen({
  session,
  onSessionUpdated,
  onOpenSettings,
  onSessionRevoked,
}: Props) {
  const [tab, setTab] = useState<GuestTab>('camera');
  const [queueCount, setQueueCount] = useState(0);
  const [albums, setAlbums] = useState<GuestAlbumSummary[]>([]);
  const [highlights, setHighlights] = useState<MediaAsset[]>([]);
  const [galleryRefreshing, setGalleryRefreshing] = useState(false);
  const [viewingAlbum, setViewingAlbum] = useState<{ id: string; title: string } | null>(null);

  const allowMainGallery = Boolean(session.event.allow_guest_view_main_gallery);

  useEffect(() => {
    return mobileSyncEngine.subscribe((q) => {
      setQueueCount(
        q.filter((i) => i.eventId === session.event.id && ['queued', 'uploading', 'waiting_wifi'].includes(i.status))
          .length
      );
    });
  }, [session.event.id]);

  // Periodically refresh /me and send heartbeat so event lifecycle, mute, and gallery visibility stay live
  const syncSessionState = useCallback(async () => {
    try {
      const me = await eventSyncApi.getMe(session.token);
      const pending = mobileSyncEngine
        .getQueue(session.event.id)
        .filter((i) => ['queued', 'uploading', 'waiting_wifi'].includes(i.status)).length;
      await eventSyncApi.sendHeartbeat(session.token, pending).catch(() => {});

      const next: GuestSession = {
        ...session,
        member: me.member,
        guestAlbum: me.guestAlbum,
        event: me.event,
      };
      onSessionUpdated(next);

      if (!me.event.allow_guest_view_main_gallery && tab === 'event_gallery') {
        setViewingAlbum(null);
        setTab('my_album');
      }
    } catch (err: any) {
      if (
        err instanceof ApiError &&
        ['SESSION_REVOKED', 'MEMBERSHIP_REVOKED', 'MEMBER_BANNED', 'EVENT_ARCHIVED'].includes(err.code)
      ) {
        onSessionRevoked(err.message);
      }
    }
  }, [session, onSessionUpdated, onSessionRevoked, tab]);

  useEffect(() => {
    syncSessionState();
    const timer = setInterval(syncSessionState, 30000);
    return () => clearInterval(timer);
  }, [syncSessionState]);

  const loadEventGallery = useCallback(async () => {
    if (!allowMainGallery) return;
    setGalleryRefreshing(true);
    try {
      const [albumRes, hiRes] = await Promise.all([
        eventSyncApi.listEventAlbums(session.token, session.event.id),
        eventSyncApi.listEventHighlights(session.token, session.event.id),
      ]);
      setAlbums(albumRes.albums);
      setHighlights(hiRes.media);
    } catch (err: any) {
      if (err instanceof ApiError && err.code === 'GALLERY_RESTRICTED') {
        Alert.alert('Gallery Private', 'The host has made the Event Gallery private.');
        setViewingAlbum(null);
        setTab('my_album');
        syncSessionState();
        return;
      }
      if (
        err instanceof ApiError &&
        ['SESSION_REVOKED', 'MEMBERSHIP_REVOKED', 'MEMBER_BANNED', 'EVENT_ARCHIVED'].includes(err.code)
      ) {
        onSessionRevoked(err.message);
      }
    } finally {
      setGalleryRefreshing(false);
    }
  }, [allowMainGallery, session.token, session.event.id, syncSessionState, onSessionRevoked]);

  useEffect(() => {
    if (tab === 'event_gallery' && allowMainGallery) {
      loadEventGallery();
    }
  }, [tab, allowMainGallery, loadEventGallery]);

  if (viewingAlbum) {
    return (
      <AlbumMediaScreen
        token={session.token}
        eventId={session.event.id}
        albumId={viewingAlbum.id}
        title={viewingAlbum.title}
        mode="guest_other"
        onBack={() => setViewingAlbum(null)}
        onGalleryRestricted={() => {
          Alert.alert('Gallery Private', 'The host has made the Event Gallery private.');
          setViewingAlbum(null);
          setTab('my_album');
          syncSessionState();
        }}
      />
    );
  }

  return (
    <View style={styles.container}>
      <View style={{ flex: 1 }}>
        {tab === 'camera' && (
          <GuestCaptureScreen
            session={session}
            onOpenQueue={() => setTab('queue')}
            onOpenSettings={onOpenSettings}
          />
        )}

        {tab === 'my_album' && (
          <AlbumMediaScreen
            token={session.token}
            eventId={session.event.id}
            title="My Album"
            mode="guest_own"
            onBack={() => setTab('camera')}
          />
        )}

        {tab === 'event_gallery' && allowMainGallery && (
          <View style={styles.galleryContainer}>
            <View style={styles.galleryHeader}>
              <Text style={styles.galleryTitle}>Event Gallery</Text>
              <Text style={styles.gallerySub}>Browse guest albums & host Highlights</Text>
            </View>

            <FlatList
              data={albums}
              keyExtractor={(a) => a.id}
              contentContainerStyle={{ padding: 14 }}
              refreshControl={<RefreshControl refreshing={galleryRefreshing} onRefresh={loadEventGallery} />}
              ListHeaderComponent={
                highlights.length > 0 ? (
                  <View style={{ marginBottom: 16 }}>
                    <Text style={styles.sectionLabel}>★ Highlights ({highlights.length})</Text>
                    <FlatList
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      data={highlights}
                      keyExtractor={(m) => m.id}
                      renderItem={({ item }) => (
                        <View style={styles.hiCard}>
                          {item.thumbnailUrl ? (
                            <Image source={{ uri: item.thumbnailUrl }} style={styles.hiImg} />
                          ) : (
                            <View style={[styles.hiImg, { backgroundColor: '#1E293B' }]} />
                          )}
                          <Text style={styles.hiAuthor} numberOfLines={1}>
                            {item.contributor_name || 'Guest'}
                          </Text>
                        </View>
                      )}
                    />
                    <Text style={[styles.sectionLabel, { marginTop: 14 }]}>Guest Albums</Text>
                  </View>
                ) : (
                  <Text style={styles.sectionLabel}>Guest Albums</Text>
                )
              }
              ListEmptyComponent={<Text style={styles.empty}>No shared albums with approved photos yet.</Text>}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={styles.albumCard}
                  onPress={() =>
                    setViewingAlbum({
                      id: item.id,
                      title: item.is_mine ? 'My Album' : `${item.display_label}'s Album`,
                    })
                  }
                >
                  {item.cover_thumbnail_url ? (
                    <Image source={{ uri: item.cover_thumbnail_url }} style={styles.albumCover} />
                  ) : (
                    <View style={[styles.albumCover, { backgroundColor: item.avatar_color || '#2563EB' }]}>
                      <Text style={styles.initials}>{item.display_label.slice(0, 2).toUpperCase()}</Text>
                    </View>
                  )}
                  <View style={{ flex: 1, marginLeft: 12 }}>
                    <Text style={styles.albumName}>
                      {item.display_label} {item.is_mine ? '(You)' : ''}
                    </Text>
                    <Text style={styles.albumMeta}>{item.approved_count || 0} photo(s)</Text>
                  </View>
                  <Text style={styles.chevron}>›</Text>
                </TouchableOpacity>
              )}
            />
          </View>
        )}

        {tab === 'queue' && (
          <GuestUploadQueueScreen session={session} onBackToCapture={() => setTab('camera')} />
        )}
      </View>

      {/* Bottom Tab Bar */}
      <View style={styles.bottomBar}>
        <TouchableOpacity style={styles.navItem} onPress={() => setTab('camera')}>
          <Text style={[styles.navText, tab === 'camera' && styles.navTextActive]}>Camera</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.navItem} onPress={() => setTab('my_album')}>
          <Text style={[styles.navText, tab === 'my_album' && styles.navTextActive]}>My Album</Text>
        </TouchableOpacity>
        {allowMainGallery && (
          <TouchableOpacity style={styles.navItem} onPress={() => setTab('event_gallery')}>
            <Text style={[styles.navText, tab === 'event_gallery' && styles.navTextActive]}>Event Gallery</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity style={styles.navItem} onPress={() => setTab('queue')}>
          <Text style={[styles.navText, tab === 'queue' && styles.navTextActive]}>
            Queue{queueCount > 0 ? ` (${queueCount})` : ''}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.navItem} onPress={onOpenSettings}>
          <Text style={styles.navText}>⚙</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  galleryContainer: { flex: 1, backgroundColor: '#F8FAFC' },
  galleryHeader: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderColor: '#E2E8F0',
  },
  galleryTitle: { fontSize: 19, fontWeight: '800', color: '#0F172A' },
  gallerySub: { fontSize: 12, color: '#64748B', marginTop: 2 },
  sectionLabel: { fontSize: 13, fontWeight: '800', color: '#334155', marginBottom: 8 },
  hiCard: { width: 110, marginRight: 10 },
  hiImg: { width: 110, height: 110, borderRadius: 10, backgroundColor: '#CBD5E1' },
  hiAuthor: { fontSize: 11, color: '#475569', marginTop: 4, fontWeight: '600' },
  albumCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  albumCover: { width: 52, height: 52, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  initials: { color: '#FFFFFF', fontWeight: '800', fontSize: 16 },
  albumName: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  albumMeta: { fontSize: 12, color: '#64748B', marginTop: 2 },
  chevron: { fontSize: 22, color: '#94A3B8' },
  empty: { textAlign: 'center', color: '#64748B', marginTop: 40, fontSize: 14 },
  bottomBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderColor: '#E2E8F0',
    paddingVertical: 10,
  },
  navItem: { flex: 1, alignItems: 'center', paddingVertical: 4 },
  navText: { fontSize: 12, fontWeight: '700', color: '#64748B' },
  navTextActive: { color: '#2563EB' },
});
