import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Alert, AppState } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as MediaLibrary from 'expo-media-library';
import * as FileSystem from 'expo-file-system/legacy';
import {
  mobileSyncEngine,
  requestMediaLibraryAccess,
  scanEventWindowMedia,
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

  const pendingCount = queue.filter((q) => ['queued', 'uploading', 'waiting_wifi'].includes(q.status)).length;

  useEffect(() => {
    const unsub = mobileSyncEngine.subscribe((q, s) => {
      setQueue(q);
      setSettings(s);
    });
    return unsub;
  }, []);

  // Request Photo Library permission immediately + start persistent notification toggle
  useEffect(() => {
    let mounted = true;
    requestMediaLibraryAccess()
      .then((ok) => {
        if (mounted) setMediaPermGranted(ok);
      })
      .catch(() => {});

    startForegroundSync(session).then((started) => {
      if (mounted) setFgServiceActive(started);
    });

    return () => {
      mounted = false;
    };
  }, [session]);

  // Keep notification synced with pause/queue state
  useEffect(() => {
    if (!fgServiceActive) return;
    displayForegroundNotification({
      eventTitle: session.event.title,
      syncPaused: settings.syncPaused,
      pendingCount,
    }).catch(() => {});
  }, [fgServiceActive, session.event.title, settings.syncPaused, pendingCount]);

  // Watch normal phone camera roll: on mount, on MediaLibrary change, on AppState active, and every 8s
  useEffect(() => {
    if (!mediaPermGranted) return;

    const runSync = async () => {
      if (settings.autoWatchCameraRoll && !settings.syncPaused) {
        try {
          await scanEventWindowMedia(session.event);
        } catch {
          // Ignore transient scan errors
        }
      }
      await mobileSyncEngine.processQueue({ token: session.token });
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
  }, [session, mediaPermGranted, settings.autoWatchCameraRoll, settings.syncPaused]);

  async function handleTakePhoto() {
    if (!cameraRef.current || capturing) return;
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
      });

      if (!res.enqueued) {
        Alert.alert('Not Queued', `Skipped (${res.reason}).`);
      } else {
        mobileSyncEngine.processQueue({ token: session.token });
      }
    } catch (err: any) {
      Alert.alert('Capture Error', err?.message || 'Could not capture photo.');
    } finally {
      setCapturing(false);
    }
  }

  async function handleManualScan() {
    try {
      const ok = await requestMediaLibraryAccess();
      setMediaPermGranted(ok);
      const count = await scanEventWindowMedia(session.event);
      await mobileSyncEngine.processQueue({ token: session.token });
      Alert.alert(
        'Camera Roll Synced',
        `Added ${count} new event-window item(s). Any shots taken while Sync was Paused were skipped.`
      );
    } catch (err: any) {
      Alert.alert('Scan Error', err?.message || 'Could not scan photo library.');
    }
  }

  async function handleTogglePause() {
    const updated = await mobileSyncEngine.setSyncPaused(!settings.syncPaused);
    if (!updated.syncPaused) {
      await scanEventWindowMedia(session.event).catch(() => {});
      mobileSyncEngine.processQueue({ token: session.token });
    }
  }

  return (
    <View style={styles.container}>
      <View style={styles.banner}>
        <View style={{ flex: 1 }}>
          <Text style={styles.eventTitle} numberOfLines={1}>
            {session.event.title}
          </Text>
          <Text style={styles.statusText}>
            {settings.syncPaused
              ? 'Sync Paused — normal camera shots skipped'
              : `Auto-Sync ON • ${pendingCount} pending`}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.pauseChip, settings.syncPaused && styles.pauseChipActive]}
          onPress={handleTogglePause}
        >
          <Text style={styles.pauseChipText}>{settings.syncPaused ? 'Resume' : 'Pause Sync'}</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.shadeTip}>
        <Text style={styles.shadeTipText}>
          {mediaPermGranted
            ? 'Normal phone camera sync is active. Swipe down anytime to Pause/Resume from the notification bar.'
            : 'Tap "Sync Roll" and allow Photos & Videos access to auto-sync photos from your normal phone camera.'}
        </Text>
      </View>

      <View style={styles.cameraBox}>
        {permission?.granted ? (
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

        <TouchableOpacity style={styles.shutter} onPress={handleTakePhoto} disabled={capturing}>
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
          <Text style={styles.settingsLinkText}>Privacy & Wi-Fi Settings</Text>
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
  eventTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  statusText: { color: '#94A3B8', fontSize: 12, marginTop: 2 },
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
    paddingVertical: 14,
    paddingHorizontal: 12,
  },
  shutter: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 4,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterInner: { width: 56, height: 56, borderRadius: 28, backgroundColor: '#FFFFFF' },
  sideBtn: { backgroundColor: '#1E293B', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, minWidth: 94, alignItems: 'center' },
  sideBtnText: { color: '#F8FAFC', fontWeight: '700', fontSize: 13 },
  footerLinks: { flexDirection: 'row', justifyContent: 'space-around', paddingBottom: 14 },
  settingsLinkText: { color: '#94A3B8', fontSize: 12, textDecorationLine: 'underline' },
});
