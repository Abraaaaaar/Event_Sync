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
  Switch,
  Modal,
  TextInput,
  ScrollView,
  Share,
} from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { eventSyncApi } from '../../services/api';
import { AlbumMediaScreen } from '../AlbumMediaScreen';
import type {
  EndPreview,
  EventMemberRecord,
  EventRecord,
  GuestAlbumSummary,
  MediaAsset,
} from '../../types';

type ManagerTab = 'gallery' | 'members' | 'invite' | 'settings';
type GallerySubTab = 'albums' | 'highlights';
type MemberFilter = 'all' | 'active' | 'left' | 'banned';

interface Props {
  token: string;
  event: EventRecord;
  qrPayload: string;
  webFallbackUrl: string;
  initialTab?: ManagerTab;
  onEventUpdated: (event: EventRecord, qr?: { qrPayload: string; webFallbackUrl: string }) => void;
}

export function HostEventManagerScreen({
  token,
  event: initialEvent,
  qrPayload,
  webFallbackUrl,
  initialTab = 'gallery',
  onEventUpdated,
}: Props) {
  const [tab, setTab] = useState<ManagerTab>(initialTab);
  const [gallerySub, setGallerySub] = useState<GallerySubTab>('albums');
  const [event, setEvent] = useState<EventRecord>(initialEvent);
  const [albums, setAlbums] = useState<GuestAlbumSummary[]>([]);
  const [highlights, setHighlights] = useState<MediaAsset[]>([]);
  const [members, setMembers] = useState<EventMemberRecord[]>([]);
  const [memberFilter, setMemberFilter] = useState<MemberFilter>('all');
  const [memberSearch, setMemberSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  // Drill-down into a single guest album
  const [openAlbum, setOpenAlbum] = useState<{ id: string; title: string } | null>(null);

  // Member moderation modal
  const [selectedMember, setSelectedMember] = useState<EventMemberRecord | null>(null);
  const [banConfirmOpen, setBanConfirmOpen] = useState(false);
  const [banMediaAction, setBanMediaAction] = useState<'keep' | 'hide' | 'delete'>('keep');
  const [banReason, setBanReason] = useState('');

  // End Event modal
  const [endModalOpen, setEndModalOpen] = useState(false);
  const [endPreview, setEndPreview] = useState<EndPreview | null>(null);
  const [endMode, setEndMode] = useState<'flush' | 'hard'>('flush');
  const [exporting, setExporting] = useState(false);

  const isArchived = event.status === 'archived';
  const isEnded = event.status === 'ended' || isArchived;
  const phase = event.upload_phase || (event.status === 'active' ? 'open' : 'closed');

  const refreshData = useCallback(async () => {
    setRefreshing(true);
    try {
      const [albumRes, highlightRes, memberRes] = await Promise.all([
        eventSyncApi.listEventAlbums(token, event.id),
        eventSyncApi.listEventHighlights(token, event.id),
        eventSyncApi.listEventMembers(token, event.id, 'all'),
      ]);
      setAlbums(albumRes.albums);
      setHighlights(highlightRes.media);
      setMembers(memberRes.members);
      setEvent(albumRes.event);
      onEventUpdated(albumRes.event);
    } catch (err: any) {
      Alert.alert('Refresh Error', err?.message || 'Could not refresh event data.');
    } finally {
      setRefreshing(false);
    }
  }, [token, event.id, onEventUpdated]);

  useEffect(() => {
    refreshData();
    const timer = setInterval(refreshData, 15000);
    return () => clearInterval(timer);
  }, [refreshData]);

  // --- Settings actions ---
  async function handleToggleGalleryVisibility(next: boolean) {
    const apply = async () => {
      try {
        const res = await eventSyncApi.updateEventSettings(token, event.id, {
          allowGuestViewMainGallery: next,
        });
        setEvent(res.event);
        onEventUpdated(res.event);
      } catch (err: any) {
        Alert.alert('Update Failed', err?.message || 'Could not update setting.');
      }
    };

    if (next) {
      Alert.alert(
        'Enable Shared Event Gallery?',
        "All active guests will be able to browse every guest's album and Highlights. Hidden photos stay private.",
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Enable', onPress: apply },
        ]
      );
    } else {
      await apply();
    }
  }

  async function handleToggleWithdrawOnLeave(next: boolean) {
    try {
      const res = await eventSyncApi.updateEventSettings(token, event.id, {
        allowGuestWithdrawOnLeave: next,
      });
      setEvent(res.event);
      onEventUpdated(res.event);
    } catch (err: any) {
      Alert.alert('Update Failed', err?.message || 'Could not update setting.');
    }
  }

  async function handleToggleJoinsLocked(next: boolean) {
    try {
      const res = await eventSyncApi.updateEventSettings(token, event.id, { joinsLocked: next });
      setEvent(res.event);
      onEventUpdated(res.event);
    } catch (err: any) {
      Alert.alert('Update Failed', err?.message || 'Could not update join lock.');
    }
  }

  function handleRotateInvite() {
    Alert.alert(
      'Regenerate Invite Code?',
      'The old QR code and invite code will stop working immediately. Guests who already joined stay connected.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Regenerate',
          style: 'destructive',
          onPress: async () => {
            try {
              const res = await eventSyncApi.rotateInviteCode(token, event.id);
              setEvent(res.event);
              onEventUpdated(res.event, {
                qrPayload: res.qrPayload,
                webFallbackUrl: res.webFallbackUrl,
              });
              Alert.alert('New Invite Ready', `New invite code: ${res.inviteCode}`);
            } catch (err: any) {
              Alert.alert('Rotate Failed', err?.message || 'Could not rotate code.');
            }
          },
        },
      ]
    );
  }

  async function openEndEventModal() {
    try {
      const preview = await eventSyncApi.getEndPreview(token, event.id);
      setEndPreview(preview);
      setEndMode(preview.uploadFlushMinutes > 0 ? 'flush' : 'hard');
      setEndModalOpen(true);
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Could not load event status.');
    }
  }

  async function confirmEndEvent() {
    try {
      const res = await eventSyncApi.endEvent(token, event.id, endMode);
      setEvent(res.event);
      onEventUpdated(res.event);
      setEndModalOpen(false);
      Alert.alert(
        'Event Ended',
        endMode === 'flush'
          ? 'New joins are closed. Pending guest uploads can still finish during the grace period.'
          : 'Event ended immediately. No new uploads will be accepted.'
      );
    } catch (err: any) {
      Alert.alert('End Failed', err?.message || 'Could not end event.');
    }
  }

  async function handleArchiveEvent() {
    Alert.alert('Archive Event?', 'Archived events become read-only. You can still browse and export ZIPs.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Archive',
        onPress: async () => {
          try {
            const res = await eventSyncApi.archiveEvent(token, event.id);
            setEvent(res.event);
            onEventUpdated(res.event);
          } catch (err: any) {
            Alert.alert('Cannot Archive Yet', err?.message || 'Try again after the upload grace period ends.');
          }
        },
      },
    ]);
  }

  async function handleExport(scope: 'all' | 'highlights') {
    setExporting(true);
    try {
      const res = await eventSyncApi.exportEventZip(token, event.id, { scope });
      if (res.downloadUrl) {
        Alert.alert('Export Ready', `Packaged ${res.fileCount} original file(s) into a ZIP archive.`, [
          { text: 'Close', style: 'cancel' },
          { text: 'Download ZIP', onPress: () => Linking.openURL(res.downloadUrl!) },
        ]);
      } else {
        Alert.alert('Export Manifest Ready', `${res.fileCount} files prepared for download.`);
      }
      refreshData();
    } catch (err: any) {
      Alert.alert('Export Failed', err?.message || 'No approved media available to export.');
    } finally {
      setExporting(false);
    }
  }

  // --- Member moderation actions ---
  async function handleToggleMute(member: EventMemberRecord) {
    try {
      await eventSyncApi.muteMemberUploads(token, event.id, member.id, !member.uploads_muted);
      setSelectedMember(null);
      refreshData();
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Could not update mute state.');
    }
  }

  function handleRemoveMember(member: EventMemberRecord) {
    Alert.alert(
      `Remove ${member.display_name}?`,
      'Their session will end immediately, but they can rejoin with the QR code if the event is open.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove (Keep Photos)',
          onPress: async () => {
            await eventSyncApi.removeMember(token, event.id, member.id, { mediaAction: 'keep' });
            setSelectedMember(null);
            refreshData();
          },
        },
        {
          text: 'Remove & Delete Photos',
          style: 'destructive',
          onPress: async () => {
            await eventSyncApi.removeMember(token, event.id, member.id, { mediaAction: 'delete' });
            setSelectedMember(null);
            refreshData();
          },
        },
      ]
    );
  }

  async function handleConfirmBan() {
    if (!selectedMember) return;
    try {
      await eventSyncApi.banMember(token, event.id, selectedMember.id, {
        mediaAction: banMediaAction,
        reason: banReason.trim() || undefined,
      });
      setBanConfirmOpen(false);
      setSelectedMember(null);
      setBanReason('');
      setBanMediaAction('keep');
      refreshData();
    } catch (err: any) {
      Alert.alert('Ban Failed', err?.message || 'Could not ban member.');
    }
  }

  async function handleUnbanMember(member: EventMemberRecord) {
    try {
      await eventSyncApi.unbanMember(token, event.id, member.id);
      setSelectedMember(null);
      refreshData();
    } catch (err: any) {
      Alert.alert('Unban Failed', err?.message || 'Could not unban member.');
    }
  }

  if (openAlbum) {
    return (
      <AlbumMediaScreen
        token={token}
        eventId={event.id}
        albumId={openAlbum.id}
        title={openAlbum.title}
        mode="host"
        isArchived={isArchived}
        onBack={() => {
          setOpenAlbum(null);
          refreshData();
        }}
      />
    );
  }

  const filteredMembers = members.filter((m) => {
    if (memberFilter !== 'all' && m.status !== memberFilter) return false;
    if (memberSearch.trim() && !m.display_name.toLowerCase().includes(memberSearch.trim().toLowerCase())) {
      return false;
    }
    return true;
  });

  const activeCount = members.filter((m) => m.status === 'active').length;
  const leftCount = members.filter((m) => m.status === 'left').length;
  const bannedCount = members.filter((m) => m.status === 'banned').length;
  const usedMb = ((event.used_storage_bytes || 0) / (1024 * 1024)).toFixed(1);
  const quotaMb = ((event.max_storage_bytes || 0) / (1024 * 1024)).toFixed(0);

  const statusBadge =
    isArchived
      ? { label: 'ARCHIVED', bg: '#475569' }
      : phase === 'flush'
      ? { label: 'FINISHING UPLOADS', bg: '#D97706' }
      : isEnded
      ? { label: 'ENDED', bg: '#64748B' }
      : { label: 'LIVE', bg: '#16A34A' };

  return (
    <View style={styles.container}>
      {/* Event Manager Header */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <View style={styles.titleRow}>
            <Text style={styles.title} numberOfLines={1}>
              {event.title}
            </Text>
            <View style={[styles.statusPill, { backgroundColor: statusBadge.bg }]}>
              <Text style={styles.statusPillText}>{statusBadge.label}</Text>
            </View>
          </View>
          <Text style={styles.meta}>
            {albums.length} albums • {activeCount} active • {usedMb} / {quotaMb} MB
          </Text>
        </View>
        <TouchableOpacity style={styles.qrChip} onPress={() => setTab('invite')}>
          <Text style={styles.qrChipText}>{event.invite_code}</Text>
        </TouchableOpacity>
      </View>

      {/* Event Manager Tabs: Gallery | Members | Invite | Settings */}
      <View style={styles.tabBar}>
        {(
          [
            ['gallery', 'Gallery'],
            ['members', `Members (${members.length})`],
            ['invite', 'Invite'],
            ['settings', 'Settings'],
          ] as [ManagerTab, string][]
        ).map(([key, label]) => (
          <TouchableOpacity
            key={key}
            style={[styles.tabBtn, tab === key && styles.tabBtnActive]}
            onPress={() => setTab(key)}
          >
            <Text style={[styles.tabText, tab === key && styles.tabTextActive]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* TAB 1: GALLERY (Albums | Highlights) */}
      {tab === 'gallery' && (
        <View style={{ flex: 1 }}>
          <View style={styles.subSegment}>
            <TouchableOpacity
              style={[styles.subBtn, gallerySub === 'albums' && styles.subBtnActive]}
              onPress={() => setGallerySub('albums')}
            >
              <Text style={[styles.subText, gallerySub === 'albums' && styles.subTextActive]}>
                Guest Albums ({albums.length})
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.subBtn, gallerySub === 'highlights' && styles.subBtnActive]}
              onPress={() => setGallerySub('highlights')}
            >
              <Text style={[styles.subText, gallerySub === 'highlights' && styles.subTextActive]}>
                ★ Highlights ({highlights.length})
              </Text>
            </TouchableOpacity>
          </View>

          {gallerySub === 'albums' ? (
            <FlatList
              data={albums}
              keyExtractor={(a) => a.id}
              contentContainerStyle={{ padding: 14 }}
              refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refreshData} />}
              ListEmptyComponent={
                <Text style={styles.empty}>No guests have joined yet. Open the Invite tab to share the QR code.</Text>
              }
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={styles.albumCard}
                  onPress={() => setOpenAlbum({ id: item.id, title: `${item.display_label}'s Album` })}
                >
                  {item.cover_thumbnail_url ? (
                    <Image source={{ uri: item.cover_thumbnail_url }} style={styles.albumCover} />
                  ) : (
                    <View style={[styles.albumCover, { backgroundColor: item.avatar_color || '#2563EB' }]}>
                      <Text style={styles.initials}>
                        {item.display_label.slice(0, 2).toUpperCase()}
                      </Text>
                    </View>
                  )}
                  <View style={{ flex: 1, marginLeft: 12 }}>
                    <View style={styles.nameRow}>
                      <Text style={styles.albumName} numberOfLines={1}>
                        {item.display_label}
                      </Text>
                      {item.member_status === 'left' && <Text style={styles.chipLeft}>LEFT</Text>}
                      {item.member_status === 'banned' && <Text style={styles.chipBanned}>BANNED</Text>}
                      {item.uploads_muted && item.member_status === 'active' && (
                        <Text style={styles.chipMuted}>MUTED</Text>
                      )}
                    </View>
                    <Text style={styles.albumMeta}>
                      {item.media_count || 0} photos • {((item.total_bytes || 0) / (1024 * 1024)).toFixed(1)} MB
                    </Text>
                    {(item.pending_queue_count || 0) > 0 && !isEnded && (
                      <Text style={styles.pendingNote}>{item.pending_queue_count} waiting on phone</Text>
                    )}
                  </View>
                  <Text style={styles.chevron}>›</Text>
                </TouchableOpacity>
              )}
            />
          ) : (
            <FlatList
              data={highlights}
              keyExtractor={(m) => m.id}
              numColumns={2}
              contentContainerStyle={{ padding: 14 }}
              columnWrapperStyle={{ gap: 10, marginBottom: 10 }}
              refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refreshData} />}
              ListEmptyComponent={
                <Text style={styles.empty}>
                  Nothing featured yet. Open a guest&apos;s album and tap &quot;Add to Highlights&quot;.
                </Text>
              }
              renderItem={({ item }) => (
                <View style={styles.highlightCard}>
                  {item.thumbnailUrl ? (
                    <Image source={{ uri: item.thumbnailUrl }} style={styles.highlightThumb} />
                  ) : (
                    <View style={[styles.highlightThumb, { backgroundColor: '#1E293B' }]} />
                  )}
                  <View style={styles.highlightFooter}>
                    <Text style={styles.albumMeta} numberOfLines={1}>
                      {item.contributor_name || 'Guest'}
                    </Text>
                    {!isArchived && (
                      <TouchableOpacity
                        onPress={async () => {
                          await eventSyncApi.setMediaFeatured(token, event.id, item.id, false);
                          refreshData();
                        }}
                      >
                        <Text style={styles.removeLink}>Remove</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              )}
            />
          )}
        </View>
      )}

      {/* TAB 2: MEMBERS (All / Active / Left / Banned + Moderation Actions) */}
      {tab === 'members' && (
        <View style={{ flex: 1 }}>
          <View style={styles.memberControls}>
            <TextInput
              style={styles.searchInput}
              value={memberSearch}
              onChangeText={setMemberSearch}
              placeholder="Search members..."
            />
            <View style={styles.filterRow}>
              {(
                [
                  ['all', `All (${members.length})`],
                  ['active', `Active (${activeCount})`],
                  ['left', `Left (${leftCount})`],
                  ['banned', `Banned (${bannedCount})`],
                ] as [MemberFilter, string][]
              ).map(([f, label]) => (
                <TouchableOpacity
                  key={f}
                  style={[styles.filterChip, memberFilter === f && styles.filterChipActive]}
                  onPress={() => setMemberFilter(f)}
                >
                  <Text style={[styles.filterText, memberFilter === f && styles.filterTextActive]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>

          <FlatList
            data={filteredMembers}
            keyExtractor={(m) => m.id}
            contentContainerStyle={{ padding: 14 }}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refreshData} />}
            ListEmptyComponent={<Text style={styles.empty}>No members match this filter.</Text>}
            renderItem={({ item }) => (
              <TouchableOpacity style={styles.memberRow} onPress={() => setSelectedMember(item)}>
                <View style={[styles.avatar, { backgroundColor: item.avatar_color || '#2563EB' }]}>
                  <Text style={styles.initials}>{item.display_name.slice(0, 2).toUpperCase()}</Text>
                </View>
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <View style={styles.nameRow}>
                    <Text style={styles.albumName} numberOfLines={1}>
                      {item.display_name}
                    </Text>
                    {item.status === 'active' && !item.uploads_muted && <Text style={styles.chipActive}>ACTIVE</Text>}
                    {item.status === 'active' && item.uploads_muted && <Text style={styles.chipMuted}>MUTED</Text>}
                    {item.status === 'left' && <Text style={styles.chipLeft}>LEFT</Text>}
                    {item.status === 'banned' && <Text style={styles.chipBanned}>BANNED</Text>}
                  </View>
                  <Text style={styles.albumMeta}>
                    {item.media_count || 0} photos
                    {item.last_seen_at ? ` • Seen ${new Date(item.last_seen_at).toLocaleTimeString()}` : ''}
                  </Text>
                  {item.ban_reason ? <Text style={styles.banReasonText}>Reason: {item.ban_reason}</Text> : null}
                </View>
                <Text style={styles.moreDots}>⋯</Text>
              </TouchableOpacity>
            )}
          />
        </View>
      )}

      {/* TAB 3: INVITE (QR Code, Share, Lock Joins, Regenerate Code) */}
      {tab === 'invite' && (
        <ScrollView contentContainerStyle={styles.inviteContainer}>
          {isEnded ? (
            <View style={styles.endedNotice}>
              <Text style={styles.endedNoticeText}>Invites are closed because this event has ended.</Text>
            </View>
          ) : (
            <>
              <View style={styles.qrBox}>
                <QRCode value={qrPayload || `eventsync://join/${event.invite_code}`} size={200} />
              </View>
              <Text style={styles.codeLabel}>INVITE CODE</Text>
              <Text style={styles.codeValue}>{event.invite_code}</Text>

              <TouchableOpacity
                style={styles.primaryBtn}
                onPress={() =>
                  Share.share({
                    message: `Join "${event.title}" on EventSync! Code: ${event.invite_code} (${webFallbackUrl})`,
                  })
                }
              >
                <Text style={styles.primaryBtnText}>Share Invite Link & Code</Text>
              </TouchableOpacity>

              <View style={styles.settingCard}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <Text style={styles.settingTitle}>Lock new joins</Text>
                  <Text style={styles.settingSub}>Pause new guests from joining without ending the event</Text>
                </View>
                <Switch value={Boolean(event.joins_locked)} onValueChange={handleToggleJoinsLocked} />
              </View>

              <TouchableOpacity style={styles.outlineDangerBtn} onPress={handleRotateInvite}>
                <Text style={styles.outlineDangerText}>Regenerate Invite Code</Text>
              </TouchableOpacity>
            </>
          )}
        </ScrollView>
      )}

      {/* TAB 4: SETTINGS (Visibility, Withdraw, Export, End Event, Archive) */}
      {tab === 'settings' && (
        <ScrollView contentContainerStyle={styles.settingsContainer}>
          {isArchived && (
            <View style={styles.endedNotice}>
              <Text style={styles.endedNoticeText}>Archived events are read-only. Exports remain available.</Text>
            </View>
          )}

          <View style={styles.settingCard}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.settingTitle}>Guests can view the Event Gallery</Text>
              <Text style={styles.settingSub}>
                {event.allow_guest_view_main_gallery
                  ? 'Shared: guests can browse everyone’s approved albums & Highlights'
                  : 'Private: guests only see their own album'}
              </Text>
            </View>
            <Switch
              disabled={isArchived}
              value={Boolean(event.allow_guest_view_main_gallery)}
              onValueChange={handleToggleGalleryVisibility}
            />
          </View>

          <View style={styles.settingCard}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.settingTitle}>Let guests remove their photos when leaving</Text>
              <Text style={styles.settingSub}>Only applies while the event is live or finishing uploads</Text>
            </View>
            <Switch
              disabled={isArchived}
              value={Boolean(event.allow_guest_withdraw_on_leave)}
              onValueChange={handleToggleWithdrawOnLeave}
            />
          </View>

          <Text style={styles.sectionHeader}>Export Originals (ZIP)</Text>
          <TouchableOpacity
            style={styles.darkBtn}
            disabled={exporting}
            onPress={() => handleExport('all')}
          >
            <Text style={styles.primaryBtnText}>
              {exporting ? 'Building ZIP...' : 'Export All Guest Albums (ZIP)'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.secondaryFullBtn, { marginTop: 8 }]}
            disabled={exporting || highlights.length === 0}
            onPress={() => handleExport('highlights')}
          >
            <Text style={styles.secondaryFullText}>Export Highlights Only ({highlights.length})</Text>
          </TouchableOpacity>

          <Text style={styles.sectionHeader}>Event Lifecycle</Text>
          {event.status === 'active' && (
            <TouchableOpacity style={styles.dangerFullBtn} onPress={openEndEventModal}>
              <Text style={styles.primaryBtnText}>End Event</Text>
            </TouchableOpacity>
          )}
          {event.status === 'ended' && (
            <TouchableOpacity style={styles.secondaryFullBtn} onPress={handleArchiveEvent}>
              <Text style={styles.secondaryFullText}>Archive Event (Read-Only)</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
      )}

      {/* Member Actions Sheet Modal */}
      <Modal
        visible={Boolean(selectedMember) && !banConfirmOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedMember(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{selectedMember?.display_name}</Text>
            <Text style={styles.modalSub}>
              Status: {selectedMember?.status.toUpperCase()} • {selectedMember?.media_count || 0} photos
            </Text>

            {selectedMember?.album_id && (
              <TouchableOpacity
                style={styles.primaryBtn}
                onPress={() => {
                  const m = selectedMember;
                  setSelectedMember(null);
                  setOpenAlbum({ id: m.album_id!, title: `${m.display_name}'s Album` });
                }}
              >
                <Text style={styles.primaryBtnText}>Open Album</Text>
              </TouchableOpacity>
            )}

            {!isArchived && selectedMember?.status === 'active' && (
              <>
                <TouchableOpacity
                  style={[styles.secondaryFullBtn, { marginTop: 8 }]}
                  onPress={() => handleToggleMute(selectedMember)}
                >
                  <Text style={styles.secondaryFullText}>
                    {selectedMember.uploads_muted ? 'Unmute Uploads' : 'Mute Uploads'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.secondaryFullBtn, { marginTop: 8 }]}
                  onPress={() => handleRemoveMember(selectedMember)}
                >
                  <Text style={styles.secondaryFullText}>Remove from Event (Kick)</Text>
                </TouchableOpacity>
              </>
            )}

            {!isArchived && selectedMember && selectedMember.status !== 'banned' && (
              <TouchableOpacity
                style={[styles.dangerFullBtn, { marginTop: 8 }]}
                onPress={() => setBanConfirmOpen(true)}
              >
                <Text style={styles.primaryBtnText}>Ban Member</Text>
              </TouchableOpacity>
            )}

            {!isArchived && selectedMember?.status === 'banned' && (
              <TouchableOpacity
                style={[styles.primaryBtn, { marginTop: 8 }]}
                onPress={() => handleUnbanMember(selectedMember)}
              >
                <Text style={styles.primaryBtnText}>Unban Member</Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity style={styles.closeBtn} onPress={() => setSelectedMember(null)}>
              <Text style={styles.closeBtnText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Ban Confirmation Modal */}
      <Modal
        visible={banConfirmOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setBanConfirmOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Ban {selectedMember?.display_name}?</Text>
            <Text style={styles.modalSub}>
              Their access is revoked immediately and this device cannot rejoin unless you unban them.
            </Text>

            <Text style={styles.smallLabel}>What should happen to their uploaded photos?</Text>
            {(['keep', 'hide', 'delete'] as const).map((opt) => (
              <TouchableOpacity
                key={opt}
                style={[styles.radioRow, banMediaAction === opt && styles.radioRowSelected]}
                onPress={() => setBanMediaAction(opt)}
              >
                <Text style={styles.radioRowText}>
                  {banMediaAction === opt ? '◉ ' : '○ '}
                  {opt === 'keep'
                    ? 'Keep in event archive'
                    : opt === 'hide'
                    ? 'Hide from all guests'
                    : 'Delete permanently'}
                </Text>
              </TouchableOpacity>
            ))}

            <TextInput
              style={[styles.searchInput, { marginTop: 8, marginBottom: 12 }]}
              value={banReason}
              onChangeText={setBanReason}
              placeholder="Optional reason (host-only)"
            />

            <TouchableOpacity style={styles.dangerFullBtn} onPress={handleConfirmBan}>
              <Text style={styles.primaryBtnText}>Confirm Ban</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.closeBtn} onPress={() => setBanConfirmOpen(false)}>
              <Text style={styles.closeBtnText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* End Event Confirmation Modal */}
      <Modal
        visible={endModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setEndModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>End &quot;{event.title}&quot;?</Text>
            {endPreview && (
              <View style={styles.previewBox}>
                <Text style={styles.previewLine}>
                  • {endPreview.activeMembers} active guest(s) · {endPreview.reportedPendingItems} photo(s) waiting on phones
                </Text>
                <Text style={styles.previewLine}>• {endPreview.inFlightPresigned} upload(s) in progress</Text>
                <Text style={styles.previewLine}>
                  • Export: {endPreview.lastExportedAt ? `Last exported ${new Date(endPreview.lastExportedAt).toLocaleTimeString()}` : 'Not exported yet'}
                </Text>
              </View>
            )}

            <TouchableOpacity
              style={[styles.radioRow, endMode === 'flush' && styles.radioRowSelected]}
              onPress={() => setEndMode('flush')}
            >
              <Text style={styles.radioRowText}>
                {endMode === 'flush' ? '◉ ' : '○ '}Finish pending uploads ({endPreview?.uploadFlushMinutes ?? 15} min)
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.radioRow, endMode === 'hard' && styles.radioRowSelected]}
              onPress={() => setEndMode('hard')}
            >
              <Text style={styles.radioRowText}>
                {endMode === 'hard' ? '◉ ' : '○ '}Stop immediately (hard cutoff)
              </Text>
            </TouchableOpacity>

            <Text style={styles.modalSub}>
              New guests can no longer join. You keep full access to all albums, moderation, and ZIP export.
            </Text>

            <TouchableOpacity style={styles.dangerFullBtn} onPress={confirmEndEvent}>
              <Text style={styles.primaryBtnText}>End Event</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.closeBtn} onPress={() => setEndModalOpen(false)}>
              <Text style={styles.closeBtnText}>Cancel</Text>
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
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderColor: '#E2E8F0',
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 18, fontWeight: '800', color: '#0F172A', flexShrink: 1 },
  statusPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  statusPillText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
  meta: { fontSize: 12, color: '#64748B', marginTop: 2 },
  qrChip: { backgroundColor: '#DBEAFE', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, marginLeft: 8 },
  qrChipText: { color: '#1D4ED8', fontWeight: '800', fontSize: 12 },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderColor: '#E2E8F0',
  },
  tabBtn: { flex: 1, paddingVertical: 12, alignItems: 'center', borderBottomWidth: 2, borderColor: 'transparent' },
  tabBtnActive: { borderColor: '#2563EB' },
  tabText: { fontSize: 12, fontWeight: '700', color: '#64748B' },
  tabTextActive: { color: '#2563EB' },
  subSegment: { flexDirection: 'row', padding: 12, paddingBottom: 0, gap: 8 },
  subBtn: {
    flex: 1,
    backgroundColor: '#E2E8F0',
    paddingVertical: 9,
    borderRadius: 10,
    alignItems: 'center',
  },
  subBtnActive: { backgroundColor: '#0F172A' },
  subText: { fontSize: 13, fontWeight: '700', color: '#334155' },
  subTextActive: { color: '#FFFFFF' },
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
  albumCover: {
    width: 54,
    height: 54,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#CBD5E1',
  },
  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  initials: { color: '#FFFFFF', fontWeight: '800', fontSize: 16 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  albumName: { fontSize: 15, fontWeight: '700', color: '#0F172A', flexShrink: 1 },
  albumMeta: { fontSize: 12, color: '#64748B', marginTop: 2 },
  pendingNote: { fontSize: 11, color: '#D97706', fontWeight: '600', marginTop: 2 },
  chevron: { fontSize: 22, color: '#94A3B8', paddingLeft: 8 },
  moreDots: { fontSize: 20, color: '#64748B', paddingHorizontal: 8 },
  chipActive: { fontSize: 10, fontWeight: '800', color: '#15803D', backgroundColor: '#DCFCE7', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  chipLeft: { fontSize: 10, fontWeight: '800', color: '#475569', backgroundColor: '#E2E8F0', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  chipMuted: { fontSize: 10, fontWeight: '800', color: '#B45309', backgroundColor: '#FEF3C7', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  chipBanned: { fontSize: 10, fontWeight: '800', color: '#B91C1C', backgroundColor: '#FEE2E2', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  highlightCard: { flex: 1, backgroundColor: '#FFFFFF', borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: '#E2E8F0' },
  highlightThumb: { width: '100%', height: 140 },
  highlightFooter: { flexDirection: 'row', justifyContent: 'space-between', padding: 8, alignItems: 'center' },
  removeLink: { color: '#DC2626', fontSize: 12, fontWeight: '700' },
  memberControls: { padding: 14, paddingBottom: 0 },
  searchInput: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  filterRow: { flexDirection: 'row', gap: 6, marginTop: 10 },
  filterChip: { flex: 1, backgroundColor: '#E2E8F0', paddingVertical: 7, borderRadius: 8, alignItems: 'center' },
  filterChipActive: { backgroundColor: '#2563EB' },
  filterText: { fontSize: 11, fontWeight: '700', color: '#334155' },
  filterTextActive: { color: '#FFFFFF' },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  banReasonText: { fontSize: 11, color: '#DC2626', marginTop: 2 },
  inviteContainer: { padding: 20, alignItems: 'center' },
  qrBox: { backgroundColor: '#FFFFFF', padding: 18, borderRadius: 16, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 14 },
  codeLabel: { fontSize: 11, fontWeight: '700', color: '#64748B', letterSpacing: 1.5 },
  codeValue: { fontSize: 30, fontWeight: '800', color: '#0F172A', letterSpacing: 4, marginBottom: 16 },
  settingsContainer: { padding: 16 },
  settingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 12,
  },
  settingTitle: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  settingSub: { fontSize: 12, color: '#64748B', marginTop: 2 },
  sectionHeader: { fontSize: 13, fontWeight: '800', color: '#475569', marginTop: 10, marginBottom: 8, textTransform: 'uppercase' },
  primaryBtn: { width: '100%', backgroundColor: '#2563EB', paddingVertical: 14, borderRadius: 12, alignItems: 'center', marginBottom: 12 },
  darkBtn: { width: '100%', backgroundColor: '#0F172A', paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  dangerFullBtn: { width: '100%', backgroundColor: '#DC2626', paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  primaryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  secondaryFullBtn: { width: '100%', backgroundColor: '#E2E8F0', paddingVertical: 13, borderRadius: 12, alignItems: 'center' },
  secondaryFullText: { color: '#0F172A', fontWeight: '700', fontSize: 14 },
  outlineDangerBtn: { width: '100%', borderWidth: 1.5, borderColor: '#DC2626', paddingVertical: 13, borderRadius: 12, alignItems: 'center' },
  outlineDangerText: { color: '#DC2626', fontWeight: '700', fontSize: 14 },
  endedNotice: { width: '100%', backgroundColor: '#FEF3C7', borderRadius: 10, padding: 12, marginBottom: 14 },
  endedNoticeText: { color: '#92400E', fontWeight: '600', fontSize: 13 },
  empty: { textAlign: 'center', color: '#64748B', marginTop: 48, fontSize: 14, paddingHorizontal: 20 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.75)', justifyContent: 'center', padding: 20 },
  modalCard: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 18 },
  modalTitle: { fontSize: 19, fontWeight: '800', color: '#0F172A', marginBottom: 4 },
  modalSub: { fontSize: 13, color: '#475569', marginBottom: 14, lineHeight: 19 },
  smallLabel: { fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 6 },
  previewBox: { backgroundColor: '#F8FAFC', borderRadius: 10, padding: 12, marginBottom: 12, borderWidth: 1, borderColor: '#E2E8F0' },
  previewLine: { fontSize: 13, color: '#1E293B', marginBottom: 4 },
  radioRow: { padding: 12, borderRadius: 10, borderWidth: 1, borderColor: '#CBD5E1', marginBottom: 8 },
  radioRowSelected: { borderColor: '#2563EB', backgroundColor: '#EFF6FF' },
  radioRowText: { fontSize: 13, fontWeight: '700', color: '#0F172A' },
  closeBtn: { paddingVertical: 12, alignItems: 'center', marginTop: 4 },
  closeBtnText: { color: '#475569', fontWeight: '700', fontSize: 14 },
});
