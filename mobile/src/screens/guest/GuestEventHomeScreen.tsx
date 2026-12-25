import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  FlatList,
  Image,
  RefreshControl,
  Alert,
  ScrollView,
  Switch,
  Modal,
  ActivityIndicator,
} from 'react-native';
import { ApiError, eventSyncApi } from '../../services/api';
import {
  mobileSyncEngine,
  requestMediaLibraryAccess,
  scanEventWindowMediaWithDiagnostics,
  type ScanDiagnostics,
} from '../../services/mediaWatcher';
import {
  startForegroundSync,
  subscribeToSyncWatcherStatus,
  toggleSyncPausedForSession,
  updateActiveSyncSession,
} from '../../services/foregroundSyncService';
import { executeGuestLeave } from '../../services/sessionLifecycle';
import { useAutoRevalidate } from '../../hooks/useAutoRevalidate';
import {
  EventInviteShareCard,
  EventManagerHeader,
  EventManagerSubSegment,
  EventManagerTabBar,
  GuestAlbumCard,
} from '../../components/EventManagerChrome';
import { GuestUploadQueueScreen } from './GuestUploadQueueScreen';
import { AlbumMediaScreen } from '../AlbumMediaScreen';
import type {
  GuestAlbumSummary,
  GuestSession,
  GuestSyncSettings,
  MediaAsset,
  UploadQueueItem,
} from '../../types';

type GuestManagerTab = 'gallery' | 'queue' | 'invite' | 'settings';
type GuestGallerySub = 'my_album' | 'event_gallery';

interface Props {
  session: GuestSession;
  onSessionUpdated: (next: GuestSession) => void;
  onLeftEvent: () => void;
  onSessionRevoked: (message: string) => void;
}

function didSessionMetadataChange(prev: GuestSession, next: GuestSession): boolean {
  return (
    prev.event.status !== next.event.status ||
    prev.event.upload_phase !== next.event.upload_phase ||
    prev.event.effective_end !== next.event.effective_end ||
    prev.event.invite_code !== next.event.invite_code ||
    Boolean(prev.event.joins_locked) !== Boolean(next.event.joins_locked) ||
    Boolean(prev.event.allow_guest_view_main_gallery) !== Boolean(next.event.allow_guest_view_main_gallery) ||
    Boolean(prev.event.allow_guest_withdraw_on_leave) !== Boolean(next.event.allow_guest_withdraw_on_leave) ||
    Boolean(prev.member?.uploads_muted) !== Boolean(next.member?.uploads_muted) ||
    prev.guestAlbum?.media_count !== next.guestAlbum?.media_count
  );
}

/**
 * Unified Guest Event Manager — matches Host Event Manager layout, header, status pill,
 * underline tab bar, album cards, and settings hierarchy while enforcing strict guest RBAC
 * (no Members management, no Invite mutations, no host settings, no in-app camera).
 */
export function GuestEventHomeScreen({
  session,
  onSessionUpdated,
  onLeftEvent,
  onSessionRevoked,
}: Props) {
  const [tab, setTab] = useState<GuestManagerTab>('gallery');
  const [gallerySub, setGallerySub] = useState<GuestGallerySub>('my_album');
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [settings, setSettings] = useState<GuestSyncSettings>(mobileSyncEngine.getSettings());
  const [lastDiag, setLastDiag] = useState<ScanDiagnostics | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  const [albums, setAlbums] = useState<GuestAlbumSummary[]>([]);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [highlights, setHighlights] = useState<MediaAsset[]>([]);
  const [viewingAlbum, setViewingAlbum] = useState<{ id: string; title: string } | null>(null);

  const [leaveModalOpen, setLeaveModalOpen] = useState(false);
  const [withdrawUploads, setWithdrawUploads] = useState(false);
  const [leaving, setLeaving] = useState(false);

  // Refs keep async callbacks stable so parent re-renders NEVER trigger refresh loops
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const onSessionUpdatedRef = useRef(onSessionUpdated);
  onSessionUpdatedRef.current = onSessionUpdated;
  const onSessionRevokedRef = useRef(onSessionRevoked);
  onSessionRevokedRef.current = onSessionRevoked;
  const isMountedRef = useRef(true);
  const meInFlightRef = useRef(false);

  const token = session.token;
  const eventId = session.event.id;
  const allowMainGallery = Boolean(session.event.allow_guest_view_main_gallery);
  const phase = session.event.upload_phase || 'open';
  const isClosed = phase === 'closed' || phase === 'archived';
  const isFlush = phase === 'flush';
  const isMuted = Boolean(session.member?.uploads_muted);
  const preview = allowMainGallery && gallerySub === 'event_gallery' && tab === 'gallery'
    ? highlights.find(item => item.id === previewId && item.event_id === eventId &&
        item.moderation_status === 'approved' && item.mime_type.startsWith('image/'))
    : undefined;
  const previewUrl = preview?.downloadUrl || preview?.thumbnailUrl;
  useEffect(() => {
    if (!previewUrl) setPreviewId(null);
  }, [previewUrl]);
  const canWithdraw = Boolean(session.event.allow_guest_withdraw_on_leave) && (phase === 'open' || phase === 'flush');

  const pendingCount = queue.filter((q) => ['queued', 'uploading', 'waiting_wifi'].includes(q.status)).length;
  const completedCount = queue.filter((q) => q.status === 'completed' || q.status === 'duplicate').length;
  const uploadedCount = session.guestAlbum?.media_count ?? completedCount;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Subscribe to sync engine queue & watcher diagnostics
  useEffect(() => {
    const unsubQueue = mobileSyncEngine.subscribe((q, s) => {
      setQueue(q.filter((i) => i.eventId === eventId));
      setSettings(s);
    });
    const unsubWatcher = subscribeToSyncWatcherStatus((diag, err) => {
      setLastDiag(diag);
      setScanError(err);
    });
    return () => {
      unsubQueue();
      unsubWatcher();
    };
  }, [eventId]);

  // Arm UI-independent background notification & MediaLibrary sync watchers ONCE per session
  useEffect(() => {
    startForegroundSync(sessionRef.current).catch(() => {});
  }, [token, eventId]);

  // Fetch /me + send heartbeat on mount and every 60s (never in a tight dependency loop)
  const syncSessionState = useCallback(async () => {
    if (meInFlightRef.current) return;
    meInFlightRef.current = true;
    try {
      const current = sessionRef.current;
      const me = await eventSyncApi.getMe(token);
      const pending = mobileSyncEngine
        .getQueue(eventId)
        .filter((i) => ['queued', 'uploading', 'waiting_wifi'].includes(i.status)).length;
      await eventSyncApi.sendHeartbeat(token, pending).catch(() => {});

      const next: GuestSession = {
        ...current,
        member: me.member,
        guestAlbum: me.guestAlbum,
        event: me.event,
      };

      if (!isMountedRef.current || mobileSyncEngine.isEventHalted(eventId)) return;
      await updateActiveSyncSession(next).catch(() => {});

      if (isMountedRef.current && didSessionMetadataChange(current, next)) {
        onSessionUpdatedRef.current(next);
      }

      if (isMountedRef.current && !me.event.allow_guest_view_main_gallery) {
        setViewingAlbum(null);
        setGallerySub('my_album');
      }
    } catch (err: any) {
      if (
        err instanceof ApiError &&
        ['SESSION_REVOKED', 'MEMBERSHIP_REVOKED', 'MEMBER_BANNED', 'EVENT_ARCHIVED'].includes(err.code)
      ) {
        onSessionRevokedRef.current(err.message);
      }
    } finally {
      meInFlightRef.current = false;
    }
  }, [token, eventId]);

  useEffect(() => {
    syncSessionState();
    const timer = setInterval(syncSessionState, 60_000);
    return () => clearInterval(timer);
  }, [syncSessionState]);

  const fetchEventGallery = useCallback(
    async ({ manual }: { manual: boolean }) => {
      if (!allowMainGallery) return;
      try {
        const [albumRes, hiRes] = await Promise.all([
          eventSyncApi.listEventAlbums(token, eventId),
          eventSyncApi.listEventHighlights(token, eventId),
        ]);
        if (!isMountedRef.current) return;
        setAlbums(albumRes.albums);
        setHighlights(hiRes.media);
      } catch (err: any) {
        if (err instanceof ApiError && err.code === 'GALLERY_RESTRICTED') {
          if (isMountedRef.current) {
            Alert.alert('Gallery Private', 'The host has made the Event Gallery private.');
            setViewingAlbum(null);
            setGallerySub('my_album');
          }
          syncSessionState();
          return;
        }
        if (
          err instanceof ApiError &&
          ['SESSION_REVOKED', 'MEMBERSHIP_REVOKED', 'MEMBER_BANNED', 'EVENT_ARCHIVED'].includes(err.code)
        ) {
          onSessionRevokedRef.current(err.message);
          return;
        }
        if (manual && isMountedRef.current) {
          Alert.alert('Refresh Error', err?.message || 'Could not load Event Gallery.');
        }
        throw err;
      }
    },
    [allowMainGallery, token, eventId, syncSessionState]
  );

  // Bounded foreground-aware silent auto-revalidation (12s) for Guest Event Gallery
  const {
    refreshing: galleryRefreshing,
    onManualRefresh: onManualGalleryRefresh,
  } = useAutoRevalidate({
    enabled: tab === 'gallery' && gallerySub === 'event_gallery' && allowMainGallery && !viewingAlbum,
    fetcher: fetchEventGallery,
    intervalMs: 12_000,
    maxBackoffMs: 60_000,
    resetKey: `${token}:${eventId}:${allowMainGallery ? 'shared' : 'private'}`,
  });

  // Immediately refresh /me album counters whenever a local upload finishes
  const prevCompletedCountRef = useRef(-1);
  useEffect(() => {
    if (prevCompletedCountRef.current >= 0 && completedCount > prevCompletedCountRef.current) {
      syncSessionState();
    }
    prevCompletedCountRef.current = completedCount;
  }, [completedCount, syncSessionState]);

  async function handleManualScan() {
    if (settings.syncPaused || isMuted) {
      Alert.alert('Sync on hold', 'Resume sync or wait for the host to unmute you.');
      return;
    }
    if (isClosed) {
      Alert.alert('Event Ended', 'Uploads are closed for this event.');
      return;
    }
    try {
      await requestMediaLibraryAccess();
      const diag = await scanEventWindowMediaWithDiagnostics(
        sessionRef.current.event,
        sessionRef.current.member?.capture_floor_at
      );
      setLastDiag(diag);
      setScanError(diag.errors.length > 0 ? diag.errors[0] : null);
      await mobileSyncEngine.processQueue({ token, eventId });

      const errLine = diag.errors.length > 0 ? `\nError: ${diag.errors[0]}` : '';
      const limitedHint =
        diag.permissionAccess === 'limited'
          ? '\nNote: Photo permission is set to Limited. Switch to "Allow all" in Android Settings so new device camera shots appear.'
          : '';

      Alert.alert(
        'Camera Roll Sync Report',
        `Scanned: ${diag.scanned} | In Window: ${diag.inWindow}\nNewly Queued: ${diag.added} | Already checked: ${diag.skippedDuplicate} | Skipped (Paused): ${diag.skippedPaused}\nFiltered: ${diag.skippedUnsupported} | Errors: ${diag.errors.length}\nNewest Photo: ${diag.newestAssetTime || 'None'}${errLine}${limitedHint}`
      );
    } catch (err: any) {
      setScanError(err?.message || 'Scan failed');
      Alert.alert('Scan Error', err?.message || 'Could not scan photo library.');
    }
  }

  async function handleTogglePause() {
    await toggleSyncPausedForSession(sessionRef.current, !settings.syncPaused);
  }

  async function handleConfirmLeave() {
    setLeaving(true);
    try {
      const retention = canWithdraw && withdrawUploads ? 'withdraw' : 'keep';
      const res = await executeGuestLeave(sessionRef.current, retention, true);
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
    } finally {
      setLeaving(false);
    }
  }

  if (viewingAlbum) {
    return (
      <AlbumMediaScreen
        token={token}
        eventId={eventId}
        albumId={viewingAlbum.id}
        title={viewingAlbum.title}
        mode="guest_other"
        onBack={() => setViewingAlbum(null)}
        onGalleryRestricted={() => {
          Alert.alert('Gallery Private', 'The host has made the Event Gallery private.');
          setViewingAlbum(null);
          setGallerySub('my_album');
          syncSessionState();
        }}
      />
    );
  }

  const syncStripText = isClosed
    ? `Event ended • ${uploadedCount} photo(s) synced`
    : isFlush
    ? `Event ended • finishing ${pendingCount} pending upload(s)`
    : isMuted
    ? 'Uploads paused by host (view-only)'
    : settings.syncPaused
    ? 'Sync Paused — device camera shots skipped'
    : !settings.autoWatchCameraRoll ? 'Manual scans • Open Queue to sync'
    : `Auto-Sync ON • ${uploadedCount} synced, ${pendingCount} pending`;

  return (
    <View style={styles.container}>
      <EventManagerHeader
        event={session.event}
        subtitle={`Guest: ${session.participant.display_name} • ${uploadedCount} synced • ${pendingCount} pending`}
        rightChipLabel={session.event.invite_code}
        onPressRightChip={() => setTab('invite')}
      />

      {/* Unified Top Underline Tab Bar — strictly guest-authorized sections (no Members/host mutations) */}
      <EventManagerTabBar
        tabs={[
          { key: 'gallery', label: 'Gallery' },
          { key: 'queue', label: `Queue (${queue.length})` },
          { key: 'invite', label: 'Invite' },
          { key: 'settings', label: 'Settings' },
        ]}
        activeTab={tab}
        onSelect={setTab}
      />

      {/* TAB 1: GALLERY (My Album | Event Gallery when host enables it — zero in-app camera) */}
      {tab === 'gallery' && (
        <View style={{ flex: 1 }}>
          {/* Device Camera Roll Sync Status Strip */}
          <View style={[styles.syncStrip, isFlush && styles.syncStripFlush, isClosed && styles.syncStripClosed]}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <Text style={styles.syncStripTitle}>{syncStripText}</Text>
              <Text style={styles.syncStripSub} numberOfLines={2}>
                {scanError
                  ? `Roll warning: ${scanError}`
                  : lastDiag
                  ? `Device roll active (${lastDiag.permissionAccess}) • ${lastDiag.inWindow} in window`
                  : 'Shoot with your phone’s normal Camera app — photos sync automatically.'}
              </Text>
            </View>
            {!isClosed && (
              <View style={styles.syncStripActions}>
                <TouchableOpacity
                  style={[styles.stripChip, settings.syncPaused && styles.stripChipPaused]}
                  onPress={handleTogglePause}
                >
                  <Text style={styles.stripChipText}>{settings.syncPaused ? 'Resume' : 'Pause'}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.stripChipSecondary} onPress={handleManualScan}>
                  <Text style={styles.stripChipText}>Sync Roll</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>

          {allowMainGallery && (
            <EventManagerSubSegment
              options={[
                { key: 'my_album', label: 'My Album' },
                { key: 'event_gallery', label: 'Event Gallery' },
              ]}
              activeKey={gallerySub}
              onSelect={setGallerySub}
            />
          )}

          {gallerySub === 'my_album' || !allowMainGallery ? (
            <View style={{ flex: 1, marginTop: 8 }}>
              <AlbumMediaScreen
                token={token}
                eventId={eventId}
                title="My Album"
                mode="guest_own"
                embedded
              />
            </View>
          ) : (
            <FlatList
              data={albums}
              keyExtractor={(a) => a.id}
              contentContainerStyle={{ padding: 14 }}
              refreshControl={
                <RefreshControl refreshing={galleryRefreshing} onRefresh={onManualGalleryRefresh} />
              }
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
                        <TouchableOpacity style={styles.hiCard}
                          accessibilityLabel={item.original_filename}
                          disabled={!item.mime_type.startsWith('image/')}
                          onPress={() => setPreviewId(item.id)}>
                          {item.thumbnailUrl ? (
                            <Image source={{ uri: item.thumbnailUrl }} style={styles.hiImg} />
                          ) : (
                            <View style={[styles.hiImg, { backgroundColor: '#1E293B' }]} />
                          )}
                          <Text style={styles.hiAuthor} numberOfLines={1}>
                            {item.contributor_name || 'Guest'}
                          </Text>
                        </TouchableOpacity>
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
                <GuestAlbumCard
                  album={item}
                  role="guest"
                  onPress={() =>
                    setViewingAlbum({
                      id: item.id,
                      title: item.is_mine ? 'My Album' : `${item.display_label}'s Album`,
                    })
                  }
                />
              )}
            />
          )}
        </View>
      )}

      {/* TAB 2: QUEUE */}
      {tab === 'queue' && <GuestUploadQueueScreen session={session} onSyncRoll={handleManualScan} />}

      {/* TAB 3: INVITE (Read-only QR & Share for guests — zero host controls) */}
      {tab === 'invite' && (
        <ScrollView contentContainerStyle={styles.inviteContainer}>
          <EventInviteShareCard
            event={session.event}
            isEnded={isClosed || session.event.status === 'ended'}
            joinsLockedNotice={Boolean(session.event.joins_locked)}
          />
          {!isClosed && session.event.status !== 'ended' && !session.event.joins_locked && (
            <Text style={styles.inviteHint}>
              Other guests can scan this QR code or enter the invite code to join this event.
            </Text>
          )}
        </ScrollView>
      )}

      {/* TAB 4: SETTINGS (Mirrors Host Settings Card Layout — strictly guest controls) */}
      {tab === 'settings' && (
        <ScrollView contentContainerStyle={styles.settingsContainer}>
          <View style={styles.windowBox}>
            <Text style={styles.windowTitle}>Active Event Window</Text>
            <Text style={styles.windowText}>Starts: {new Date(session.event.starts_at).toLocaleString()}</Text>
            <Text style={styles.windowText}>
              Ends: {new Date(session.event.effective_end || session.event.ends_at).toLocaleString()}
            </Text>
          </View>

          <View style={styles.settingCard}>
            <View style={{ flex: 1 }}>
              <Text style={styles.settingTitle}>Event Gallery Access</Text>
              <Text style={styles.settingSub}>
                {allowMainGallery
                  ? 'Shared by host: you can browse approved guest albums & Highlights'
                  : 'Private (host-controlled): you see only My Album and your upload queue'}
              </Text>
            </View>
          </View>

          <Text style={styles.sectionHeader}>Sync Preferences</Text>
          <View style={styles.settingCard}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.settingTitle}>Pause Sync</Text>
              <Text style={styles.settingSub}>Hold device camera auto-sync (also available in notification shade)</Text>
            </View>
            <Switch value={settings.syncPaused} onValueChange={handleTogglePause} />
          </View>

          <View style={styles.settingCard}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.settingTitle}>Wi-Fi Only for Large Videos</Text>
              <Text style={styles.settingSub}>Defers videos over 15 MB until Wi-Fi is available</Text>
            </View>
            <Switch
              value={settings.wifiOnlyLargeVideos}
              onValueChange={(v) => {
                mobileSyncEngine.updateSettings({ wifiOnlyLargeVideos: v });
              }}
            />
          </View>

          <View style={styles.settingCard}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.settingTitle}>Auto-Watch Device Camera Roll</Text>
              <Text style={styles.settingSub}>Automatically queue photos taken inside the event window</Text>
            </View>
            <Switch
              value={settings.autoWatchCameraRoll}
              onValueChange={(v) => {
                mobileSyncEngine.updateSettings({ autoWatchCameraRoll: v });
              }}
            />
          </View>

          <Text style={styles.sectionHeader}>Membership</Text>
          <TouchableOpacity style={styles.outlineDangerBtn} onPress={() => setLeaveModalOpen(true)}>
            <Text style={styles.outlineDangerText}>
              {phase === 'closed' ? 'Remove Event from This Phone' : 'Leave Event'}
            </Text>
          </TouchableOpacity>
        </ScrollView>
      )}

      {previewUrl && (
        <Modal visible animationType="fade" onRequestClose={() => setPreviewId(null)}>
          <View style={{ flex: 1, backgroundColor: '#0F172A', paddingVertical: 36 }}>
            <TouchableOpacity onPress={() => setPreviewId(null)} accessibilityRole="button">
              <Text style={{ padding: 18, color: 'white', textAlign: 'right' }}>Close</Text>
            </TouchableOpacity>
            <Image source={{ uri: previewUrl }} resizeMode="contain" style={{ flex: 1 }}
              onError={() => {
                setPreviewId(null);
                Alert.alert('Preview unavailable', 'Refresh the gallery and try again.');
              }} />
          </View>
        </Modal>
      )}

      {/* Leave Event Confirmation Modal */}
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
              <TouchableOpacity style={styles.withdrawRow} onPress={() => setWithdrawUploads((w) => !w)}>
                <Text style={styles.withdrawText}>
                  {withdrawUploads ? '☑ ' : '☐ '}Also remove my {uploadedCount} uploaded photo(s) from the event
                </Text>
                <Text style={styles.withdrawNote}>Photos the host already exported cannot be recalled.</Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity style={styles.dangerFullBtn} onPress={handleConfirmLeave} disabled={leaving}>
              {leaving ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.dangerFullText}>Leave Event</Text>}
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.closeBtn}
              onPress={() => setLeaveModalOpen(false)}
              disabled={leaving}
            >
              <Text style={styles.closeBtnText}>Stay</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  syncStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1E293B',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  syncStripFlush: { backgroundColor: '#78350F' },
  syncStripClosed: { backgroundColor: '#475569' },
  syncStripTitle: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  syncStripSub: { color: '#CBD5E1', fontSize: 11, marginTop: 2 },
  syncStripActions: { flexDirection: 'row', gap: 6 },
  stripChip: { backgroundColor: '#2563EB', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8 },
  stripChipPaused: { backgroundColor: '#D97706' },
  stripChipSecondary: { backgroundColor: '#334155', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8 },
  stripChipText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  sectionLabel: { fontSize: 13, fontWeight: '800', color: '#334155', marginBottom: 8 },
  hiCard: { width: 110, marginRight: 10 },
  hiImg: { width: 110, height: 110, borderRadius: 10, backgroundColor: '#CBD5E1' },
  hiAuthor: { fontSize: 11, color: '#475569', marginTop: 4, fontWeight: '600' },
  empty: { textAlign: 'center', color: '#64748B', marginTop: 40, fontSize: 14 },
  inviteContainer: { padding: 20, alignItems: 'center' },
  inviteHint: { fontSize: 13, color: '#64748B', textAlign: 'center', lineHeight: 19, marginTop: 4 },
  settingsContainer: { padding: 16 },
  windowBox: {
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
  },
  windowTitle: { fontSize: 13, fontWeight: '700', color: '#1E3A8A', marginBottom: 4 },
  windowText: { fontSize: 12, color: '#1E40AF', marginBottom: 2 },
  settingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 10,
  },
  settingTitle: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  settingSub: { fontSize: 12, color: '#64748B', marginTop: 2 },
  sectionHeader: {
    fontSize: 13,
    fontWeight: '800',
    color: '#475569',
    marginTop: 10,
    marginBottom: 8,
    textTransform: 'uppercase',
  },
  outlineDangerBtn: {
    width: '100%',
    borderWidth: 1.5,
    borderColor: '#DC2626',
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
  },
  outlineDangerText: { color: '#DC2626', fontWeight: '700', fontSize: 14 },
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
  dangerFullBtn: {
    marginTop: 10,
    backgroundColor: '#DC2626',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  dangerFullText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  closeBtn: { paddingVertical: 12, alignItems: 'center', marginTop: 4 },
  closeBtnText: { color: '#475569', fontWeight: '700', fontSize: 14 },
});
