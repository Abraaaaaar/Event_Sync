import React from 'react';
import { View, Text, TouchableOpacity, Image, StyleSheet, Share } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import type { EventRecord, GuestAlbumSummary } from '../types';

export function getEventStatusBadge(event: EventRecord): { label: string; bg: string } {
  const isArchived = event.status === 'archived';
  const isEnded = event.status === 'ended' || isArchived;
  const phase = event.upload_phase || (event.status === 'active' ? 'open' : 'closed');

  if (isArchived) return { label: 'ARCHIVED', bg: '#475569' };
  if (phase === 'flush') return { label: 'FINISHING UPLOADS', bg: '#D97706' };
  if (isEnded) return { label: 'ENDED', bg: '#64748B' };
  return { label: 'LIVE', bg: '#16A34A' };
}

export function EventManagerHeader({
  event,
  subtitle,
  rightChipLabel,
  onPressRightChip,
}: {
  event: EventRecord;
  subtitle: string;
  rightChipLabel?: string;
  onPressRightChip?: () => void;
}) {
  const statusBadge = getEventStatusBadge(event);
  return (
    <View style={chromeStyles.header}>
      <View style={{ flex: 1 }}>
        <View style={chromeStyles.titleRow}>
          <Text style={chromeStyles.title} numberOfLines={1}>
            {event.title}
          </Text>
          <View style={[chromeStyles.statusPill, { backgroundColor: statusBadge.bg }]}>
            <Text style={chromeStyles.statusPillText}>{statusBadge.label}</Text>
          </View>
        </View>
        <Text style={chromeStyles.meta} numberOfLines={1}>
          {subtitle}
        </Text>
      </View>
      {rightChipLabel ? (
        onPressRightChip ? (
          <TouchableOpacity style={chromeStyles.qrChip} onPress={onPressRightChip}>
            <Text style={chromeStyles.qrChipText}>{rightChipLabel}</Text>
          </TouchableOpacity>
        ) : (
          <View style={chromeStyles.qrChip}>
            <Text style={chromeStyles.qrChipText}>{rightChipLabel}</Text>
          </View>
        )
      ) : null}
    </View>
  );
}

export function EventManagerTabBar<T extends string>({
  tabs,
  activeTab,
  onSelect,
}: {
  tabs: Array<{ key: T; label: string }>;
  activeTab: T;
  onSelect: (key: T) => void;
}) {
  return (
    <View style={chromeStyles.tabBar}>
      {tabs.map((item) => {
        const active = activeTab === item.key;
        return (
          <TouchableOpacity
            key={item.key}
            style={[chromeStyles.tabBtn, active && chromeStyles.tabBtnActive]}
            onPress={() => onSelect(item.key)}
          >
            <Text style={[chromeStyles.tabText, active && chromeStyles.tabTextActive]} numberOfLines={1}>
              {item.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

export function EventManagerSubSegment<T extends string>({
  options,
  activeKey,
  onSelect,
}: {
  options: Array<{ key: T; label: string }>;
  activeKey: T;
  onSelect: (key: T) => void;
}) {
  return (
    <View style={chromeStyles.subSegment}>
      {options.map((opt) => {
        const active = activeKey === opt.key;
        return (
          <TouchableOpacity
            key={opt.key}
            style={[chromeStyles.subBtn, active && chromeStyles.subBtnActive]}
            onPress={() => onSelect(opt.key)}
          >
            <Text style={[chromeStyles.subText, active && chromeStyles.subTextActive]}>{opt.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

export function GuestAlbumCard({
  album,
  role,
  isEnded,
  onPress,
}: {
  album: GuestAlbumSummary;
  role: 'host' | 'guest';
  isEnded?: boolean;
  onPress: () => void;
}) {
  const count = role === 'host' ? album.media_count || 0 : album.approved_count || 0;
  const metaText =
    role === 'host'
      ? `${count} photos • ${((album.total_bytes || 0) / (1024 * 1024)).toFixed(1)} MB`
      : `${count} photo${count === 1 ? '' : 's'}`;

  return (
    <TouchableOpacity style={chromeStyles.albumCard} onPress={onPress}>
      {album.cover_thumbnail_url ? (
        <Image source={{ uri: album.cover_thumbnail_url }} style={chromeStyles.albumCover} />
      ) : (
        <View style={[chromeStyles.albumCover, { backgroundColor: album.avatar_color || '#2563EB' }]}>
          <Text style={chromeStyles.initials}>{album.display_label.slice(0, 2).toUpperCase()}</Text>
        </View>
      )}
      <View style={{ flex: 1, marginLeft: 12 }}>
        <View style={chromeStyles.nameRow}>
          <Text style={chromeStyles.albumName} numberOfLines={1}>
            {album.display_label}
            {role === 'guest' && album.is_mine ? ' (You)' : ''}
          </Text>
          {role === 'host' && album.member_status === 'left' && <Text style={chromeStyles.chipLeft}>LEFT</Text>}
          {role === 'host' && album.member_status === 'banned' && <Text style={chromeStyles.chipBanned}>BANNED</Text>}
          {role === 'host' && album.uploads_muted && album.member_status === 'active' && (
            <Text style={chromeStyles.chipMuted}>MUTED</Text>
          )}
        </View>
        <Text style={chromeStyles.albumMeta}>{metaText}</Text>
        {role === 'host' && (album.pending_queue_count || 0) > 0 && !isEnded && (
          <Text style={chromeStyles.pendingNote}>{album.pending_queue_count} waiting on phone</Text>
        )}
      </View>
      <Text style={chromeStyles.chevron}>›</Text>
    </TouchableOpacity>
  );
}

export function EventInviteShareCard({
  event,
  qrPayload,
  webFallbackUrl,
  isEnded,
  joinsLockedNotice,
}: {
  event: EventRecord;
  qrPayload?: string;
  webFallbackUrl?: string;
  isEnded: boolean;
  joinsLockedNotice?: boolean;
}) {
  if (isEnded) {
    return (
      <View style={chromeStyles.noticeBox}>
        <Text style={chromeStyles.noticeText}>Invites are closed because this event has ended.</Text>
      </View>
    );
  }

  if (joinsLockedNotice) {
    return (
      <View style={chromeStyles.noticeBox}>
        <Text style={chromeStyles.noticeText}>The host has temporarily paused new joins for this event.</Text>
      </View>
    );
  }

  const resolvedQr = qrPayload || `eventsync://join/${event.invite_code}`;
  const shareMessage = webFallbackUrl
    ? `Join "${event.title}" on EventSync! Code: ${event.invite_code} (${webFallbackUrl})`
    : `Join "${event.title}" on EventSync! Invite code: ${event.invite_code}`;

  return (
    <View style={chromeStyles.inviteCardWrap}>
      <View style={chromeStyles.qrBox}>
        <QRCode value={resolvedQr} size={200} />
      </View>
      <Text style={chromeStyles.codeLabel}>INVITE CODE</Text>
      <Text style={chromeStyles.codeValue}>{event.invite_code}</Text>
      <TouchableOpacity
        style={chromeStyles.shareBtn}
        onPress={() => Share.share({ message: shareMessage })}
      >
        <Text style={chromeStyles.shareBtnText}>Share Invite Link & Code</Text>
      </TouchableOpacity>
    </View>
  );
}

export const chromeStyles = StyleSheet.create({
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
  initials: { color: '#FFFFFF', fontWeight: '800', fontSize: 16 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  albumName: { fontSize: 15, fontWeight: '700', color: '#0F172A', flexShrink: 1 },
  albumMeta: { fontSize: 12, color: '#64748B', marginTop: 2 },
  pendingNote: { fontSize: 11, color: '#D97706', fontWeight: '600', marginTop: 2 },
  chevron: { fontSize: 22, color: '#94A3B8', paddingLeft: 8 },
  chipLeft: { fontSize: 10, fontWeight: '800', color: '#475569', backgroundColor: '#E2E8F0', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  chipMuted: { fontSize: 10, fontWeight: '800', color: '#B45309', backgroundColor: '#FEF3C7', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  chipBanned: { fontSize: 10, fontWeight: '800', color: '#B91C1C', backgroundColor: '#FEE2E2', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  inviteCardWrap: { width: '100%', alignItems: 'center' },
  qrBox: {
    backgroundColor: '#FFFFFF',
    padding: 18,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 14,
  },
  codeLabel: { fontSize: 11, fontWeight: '700', color: '#64748B', letterSpacing: 1.5 },
  codeValue: { fontSize: 30, fontWeight: '800', color: '#0F172A', letterSpacing: 4, marginBottom: 16 },
  shareBtn: {
    width: '100%',
    backgroundColor: '#2563EB',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    marginBottom: 14,
  },
  shareBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  noticeBox: { width: '100%', backgroundColor: '#FEF3C7', borderRadius: 10, padding: 12, marginBottom: 14 },
  noticeText: { color: '#92400E', fontWeight: '600', fontSize: 13 },
});
