import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Alert, AppState } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as MediaLibrary from 'expo-media-library/legacy';
import * as FileSystem from 'expo-file-system/legacy';
import {
  mobileSyncEngine,
  requestMediaLibraryAccess,
  scanEventWindowMediaWithDiagnostics,
  type ScanDiagnostics,
} from '../../services/mediaWatcher';
import {
  displayForegroundNotification,
  startForegroundSync,
} from '../../services/foregroundSyncService';
import type { GuestSession, GuestSyncSettings, UploadQueueItem } from '../../types';

interface Props {
  session: GuestSession;
  onOpenQueue: () => void;
  onOpenSettings: () => void;
}

export function GuestCaptureScreen({ session, onOpenQueue, onOpenSettings }: Props) {
  const cameraRef = useRef<CameraView | null>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [settings, setSettings] = useState<GuestSyncSettings>(mobileSyncEngine.getSettings());
  const [capturing, setCapturing] = useState(false);
  const [facing, setFacing] = useState<'back' | 'front'>('back');
  const [fgServiceActive, setFgServiceActive] = useState(false);
  const [mediaPermGranted, setMediaPermGranted] = useState(false);
  const [lastDiag, setLastDiag] = useState<ScanDiagnostics | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  const phase = session.event.upload_phase || 'open';
  const isClosed = phase === 'closed' || phase === 'archived';
  const isFlush = phase === 'flush';
  const isMuted = Boolean(session.member?.uploads_muted);
  const canCapture = phase === 'open' && !isMuted;

  const pendingCount = queue.filter((q) => ['queued', 'uploading', 'waiting_wifi'].includes(q.status)).length;
  const completedCount = queue.filter((q) => q.status === 'completed' || q.status === 'duplicate').length;

  useEffect(() => {
    const unsub = mobileSyncEngine.subscribe((q, s) => {
      setQueue(q.filter((item) => item.eventId === session.event.id));
      setSettings(s);
    });
    return unsub;
  }, [session.event.id]);

  useEffect(() => {
    let mounted = true;
    requestMediaLibraryAccess()
      .then((res) => {
        if (mounted) setMediaPermGranted(res.granted);
      })
      .catch(() => {});

    if (!isClosed) {
      startForegroundSync(session).then((started) => {
        if (mounted) setFgServiceActive(started);
      });
    }

    return () => {
      mounted = false;
    };
  }, [session, isClosed]);

  useEffect(() => {
    if (!fgServiceActive || isClosed) return;
    displayForegroundNotification({
      eventTitle: session.event.title,
      syncPaused: settings.syncPaused,
      pendingCount,
    }).catch(() => {});
  }, [fgServiceActive, isClosed, session.event.title, settings.syncPaused, pendingCount]);

  useEffect(() => {
    if (!mediaPermGranted || isClosed) return;

    const runSync = async () => {
      if (settings.autoWatchCameraRoll && !settings.syncPaused && !isMuted && (phase === 'open' || phase === 'flush')) {
        try {
          const diag = await scanEventWindowMediaWithDiagnostics(
            session.event,
            session.member?.capture_floor_at
          );
          setLastDiag(diag);
          setScanError(diag.errors.length > 0 ? diag.errors[0] : null);
        } catch (err: any) {
          setScanError(err?.message || 'Camera roll scan failed');
        }
      }
      if (!isMuted) {
        await mobileSyncEngine.processQueue({ token: session.token, eventId: session.event.id });
      }
    };

    runSync();

    const mediaSub = MediaLibrary.addListener(() => {
      runSync();
    });
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') runSync();
    });
    const interval = setInterval(runSync, 8000);

    return () => {
      mediaSub.remove();
      appSub.remove();
      clearInterval(interval);
    };
  }, [session, mediaPermGranted, settings.autoWatchCameraRoll, settings.syncPaused, isClosed, isMuted, phase]);

  async function handleTakePhoto() {
    if (!cameraRef.current || capturing || !canCapture) return;
    setCapturing(true);
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 1 });
      if (!photo?.uri) return;
      const info = await FileSystem.getInfoAsync(photo.uri);
      const sizeBytes = info.exists && 'size' in info ? Number(info.size || 0) : 1024;

      const res = await mobileSyncEngine.enqueueMedia({
        event: session.event,
        localUri: photo.uri,
        filename: `IMG_${Date.now()}.jpg`,
        mimeType: 'image/jpeg',
        sizeBytes,
        capturedAt: new Date().toISOString(),
        captureFloorAt: session.member?.capture_floor_at,
      });

      if (!res.enqueued) {
        Alert.alert('Not Queued', `Skipped (${res.reason}).`);
      } else {
        mobileSyncEngine.processQueue({ token: session.token, eventId: session.event.id });
      }
    } catch (err: any) {
      Alert.alert('Capture Error', err?.message || 'Could not capture photo.');
    } finally {
      setCapturing(false);
    }
  }

  async function handleManualScan() {
    if (isClosed) {
      Alert.alert('Event Ended', 'Uploads are closed for this event.');
      return;
    }
    try {
      const perm = await requestMediaLibraryAccess();
      setMediaPermGranted(perm.granted);
      const diag = await scanEventWindowMediaWithDiagnostics(session.event, session.member?.capture_floor_at);
      setLastDiag(diag);
      setScanError(diag.errors.length > 0 ? diag.errors[0] : null);
      await mobileSyncEngine.processQueue({ token: session.token, eventId: session.event.id });

      const errLine = diag.errors.length > 0 ? `\nError: ${diag.errors[0]}` : '';
      const limitedHint =
        diag.permissionAccess === 'limited'
          ? '\nNote: Photo permission is set to Limited. Switch to "Allow all" in Android Settings so new camera shots appear.'
          : '';

      Alert.alert(
        'Camera Roll Sync Report',
        `Scanned: ${diag.scanned} | In Window: ${diag.inWindow}\nNewly Queued: ${diag.added} | Already Synced: ${diag.skippedDuplicate} | Skipped (Paused): ${diag.skippedPaused}\nNewest Photo: ${diag.newestAssetTime || 'None'}${errLine}${limitedHint}`
      );
    } catch (err: any) {
      setScanError(err?.message || 'Scan failed');
      Alert.alert('Scan Error', err?.message || 'Could not scan photo library.');
    }
  }

  async function handleTogglePause() {
    const updated = await mobileSyncEngine.setSyncPaused(!settings.syncPaused, session.event.id);
    if (!updated.syncPaused && !isClosed) {
      await scanEventWindowMediaWithDiagnostics(session.event, session.member?.capture_floor_at).catch(() => {});
      mobileSyncEngine.processQueue({ token: session.token, eventId: session.event.id });
    }
  }

  const bannerSub = isClosed
    ? `Event ended • ${completedCount} photo(s) synced`
    : isFlush
    ? `Event ended • finishing ${pendingCount} pending upload(s)`
    : isMuted
    ? 'Uploads paused by event host'
    : settings.syncPaused
    ? 'Sync Paused — normal camera shots skipped'
    : `Auto-Sync ON • ${completedCount} uploaded, ${pendingCount} pending`;

  return (
    <View style={styles.container}>
      <View style={[styles.banner, isFlush && styles.bannerFlush, isClosed && styles.bannerClosed]}>
        <View style={{ flex: 1 }}>
          <Text style={styles.eventTitle} numberOfLines={1}>
            {session.event.title}
          </Text>
          <Text style={styles.statusText}>{bannerSub}</Text>
        </View>
        {!isClosed && (
          <TouchableOpacity
            style={[styles.pauseChip, settings.syncPaused && styles.pauseChipActive]}
            onPress={handleTogglePause}
          >
            <Text style={styles.pauseChipText}>{settings.syncPaused ? 'Resume' : 'Pause'}</Text>
          </TouchableOpacity>
        )}
      </View>

      <View style={styles.shadeTip}>
        <Text style={styles.shadeTipText}>
          {isClosed
            ? 'This event has ended. You can still view My Album (and Event Gallery if shared).'
            : isMuted
            ? 'The host has paused new uploads from your account. You can still browse albums.'
            : scanError
            ? `Roll Warning: ${scanError}`
            : lastDiag
            ? `Roll active (${lastDiag.permissionAccess}): scanned ${lastDiag.scanned}, ${lastDiag.inWindow} in window.`
            : 'Allow "All photos & videos" access so shots from your normal camera sync to your album.'}
        </Text>
      </View>

      <View style={styles.cameraBox}>
        {isClosed || isMuted ? (
          <View style={styles.permissionFallback}>
            <Text style={styles.permText}>
              {isClosed ? 'Capture disabled — event has ended.' : 'Capture disabled — uploads muted by host.'}
            </Text>
          </View>
        ) : permission?.granted ? (
          <CameraView
            key={`event-camera-${facing}`}
            ref={cameraRef}
            style={{ flex: 1, width: '100%' }}
            facing={facing}
            onMountError={(e) => {
              Alert.alert('Camera Error', e?.message || 'Camera failed to initialize.');
            }}
          />
        ) : (
          <View style={styles.permissionFallback}>
            <Text style={styles.permText}>Enable camera for in-app capture, or use your phone&apos;s normal Camera app.</Text>
            <TouchableOpacity style={styles.permBtn} onPress={requestPermission}>
              <Text style={styles.permBtnText}>Grant Camera Access</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      <View style={styles.controls}>
        <TouchableOpacity style={styles.sideBtn} onPress={handleManualScan}>
          <Text style={styles.sideBtnText}>Sync Roll</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.shutter, !canCapture && { opacity: 0.35 }]}
          onPress={handleTakePhoto}
          disabled={capturing || !canCapture}
        >
          <View style={styles.shutterInner} />
        </TouchableOpacity>

        <TouchableOpacity style={styles.sideBtn} onPress={onOpenQueue}>
          <Text style={styles.sideBtnText}>Queue ({queue.length})</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.footerLinks}>
        <TouchableOpacity onPress={() => setFacing((f) => (f === 'back' ? 'front' : 'back'))}>
          <Text style={styles.settingsLinkText}>Flip Camera ({facing})</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={onOpenSettings}>
          <Text style={styles.settingsLinkText}>Settings & Leave Event</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F172A' },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#1E293B',
  },
  bannerFlush: { backgroundColor: '#78350F' },
  bannerClosed: { backgroundColor: '#334155' },
  eventTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  statusText: { color: '#CBD5E1', fontSize: 12, marginTop: 2 },
  pauseChip: { backgroundColor: '#334155', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  pauseChipActive: { backgroundColor: '#D97706' },
  pauseChipText: { color: '#FFFFFF', fontWeight: '700', fontSize: 12 },
  shadeTip: { backgroundColor: '#172554', paddingHorizontal: 14, paddingVertical: 8 },
  shadeTipText: { color: '#BFDBFE', fontSize: 11, lineHeight: 16 },
  cameraBox: { flex: 1, marginVertical: 8, backgroundColor: '#020617' },
  permissionFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  permText: { color: '#CBD5E1', textAlign: 'center', marginBottom: 14 },
  permBtn: { backgroundColor: '#2563EB', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  permBtnText: { color: '#FFFFFF', fontWeight: '700' },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  shutter: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 4,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterInner: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#FFFFFF' },
  sideBtn: { backgroundColor: '#1E293B', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, minWidth: 94, alignItems: 'center' },
  sideBtnText: { color: '#F8FAFC', fontWeight: '700', fontSize: 13 },
  footerLinks: { flexDirection: 'row', justifyContent: 'space-around', paddingBottom: 10 },
  settingsLinkText: { color: '#94A3B8', fontSize: 12, textDecorationLine: 'underline' },
});
