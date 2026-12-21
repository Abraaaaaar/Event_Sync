import React, { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { AppNavigator } from './src/navigation/AppNavigator';
import {
  attachForegroundNotificationListener,
  registerForegroundSyncHeadlessHandlers,
  restoreForegroundSyncIfActive,
} from './src/services/foregroundSyncService';

registerForegroundSyncHeadlessHandlers();

export default function App() {
  useEffect(() => {
    restoreForegroundSyncIfActive().catch(() => {});
    return attachForegroundNotificationListener();
  }, []);

  return (
    <>
      <StatusBar style="dark" />
      <AppNavigator />
    </>
  );
}
