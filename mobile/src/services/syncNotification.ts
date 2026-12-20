import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

const SYNC_CHANNEL_ID = 'eventsync-live-sync-v2';
const SYNC_CATEGORY_ON = 'EVENTSYNC_ACTIVE_ON';
const SYNC_CATEGORY_PAUSED = 'EVENTSYNC_ACTIVE_PAUSED';
const LIVE_NOTIFICATION_ID = 'eventsync-active-event-notification';

export const ACTION_PAUSE_SYNC = 'PAUSE_SYNC';
export const ACTION_RESUME_SYNC = 'RESUME_SYNC';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

export async function setupSyncNotificationControls(): Promise<boolean> {
  try {
    const { status: existing } = await Notifications.getPermissionsAsync();
    let finalStatus = existing;
    if (existing !== 'granted') {
      const req = await Notifications.requestPermissionsAsync();
      finalStatus = req.status;
    }
    if (finalStatus !== 'granted') {
      return false;
    }

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(SYNC_CHANNEL_ID, {
        name: 'EventSync Live Camera Toggle',
        importance: Notifications.AndroidImportance.DEFAULT,
        enableVibrate: false,
      });
    }

    await Notifications.setNotificationCategoryAsync(SYNC_CATEGORY_ON, [
      {
        identifier: ACTION_PAUSE_SYNC,
        buttonTitle: 'Pause Sync',
        options: { opensAppToForeground: false },
      },
    ]);

    await Notifications.setNotificationCategoryAsync(SYNC_CATEGORY_PAUSED, [
      {
        identifier: ACTION_RESUME_SYNC,
        buttonTitle: 'Resume Sync',
        options: { opensAppToForeground: false },
      },
    ]);

    return true;
  } catch (err) {
    console.warn('[EventSync Notification Setup]', err);
    return false;
  }
}

export async function showEventSyncNotification({
  eventTitle,
  syncPaused,
  pendingCount = 0,
}: {
  eventTitle: string;
  syncPaused: boolean;
  pendingCount?: number;
}): Promise<void> {
  try {
    await Notifications.scheduleNotificationAsync({
      identifier: LIVE_NOTIFICATION_ID,
      content: {
        title: syncPaused ? `EventSync PAUSED • ${eventTitle}` : `EventSync ON • ${eventTitle}`,
        body: syncPaused
          ? 'Private mode: photos taken in your camera now will NOT be uploaded.'
          : `Normal camera photos auto-sync to event${pendingCount > 0 ? ` (${pendingCount} queued)` : ''}.`,
        categoryIdentifier: syncPaused ? SYNC_CATEGORY_PAUSED : SYNC_CATEGORY_ON,
        sticky: true,
        autoDismiss: false,
        ...(Platform.OS === 'android' ? { channelId: SYNC_CHANNEL_ID } : {}),
      },
      trigger: null,
    });
  } catch (err) {
    console.warn('[EventSync Notification Show]', err);
  }
}

export async function clearEventSyncNotification(): Promise<void> {
  try {
    await Notifications.dismissNotificationAsync(LIVE_NOTIFICATION_ID);
  } catch {
    // ignore
  }
}

export function subscribeToSyncNotificationActions(
  onToggle: (nextPaused: boolean) => void | Promise<void>
) {
  return Notifications.addNotificationResponseReceivedListener((response) => {
    const actionId = response.actionIdentifier;
    if (actionId === ACTION_PAUSE_SYNC) {
      onToggle(true);
    } else if (actionId === ACTION_RESUME_SYNC) {
      onToggle(false);
    }
  });
}