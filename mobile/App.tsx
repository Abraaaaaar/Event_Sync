import React, { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { AppNavigator } from './src/navigation/AppNavigator';
import {
  attachForegroundNotificationListener,
  registerForegroundSyncHeadlessHandlers,
} from './src/services/foregroundSyncService';

registerForegroundSyncHeadlessHandlers();

export default function App() {
  useEffect(() => {
    return attachForegroundNotificationListener();
  }, []);

  return (
    <>
      <StatusBar style="dark" />
      <AppNavigator />
    </>
  );
}