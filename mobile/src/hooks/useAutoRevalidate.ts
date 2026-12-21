import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { createAutoRevalidator, type AutoRevalidator } from '../services/autoRevalidator';

/**
 * React hook wrapping `createAutoRevalidator`:
 * - Stores `fetcher` in a ref so parent re-renders NEVER recreate timers or cause refresh loops.
 * - Automatically pauses polling when app is backgrounded or `enabled` is false.
 * - Separates silent auto-revalidation (never spins RefreshControl) from manual pull-to-refresh
 *   (always settles `refreshing = false` in `finally`).
 */
export function useAutoRevalidate({
  enabled,
  fetcher,
  intervalMs = 12_000,
  maxBackoffMs = 60_000,
  minFocusGapMs = 3_000,
  resetKey,
}: {
  enabled: boolean;
  fetcher: (ctx: { manual: boolean }) => Promise<void>;
  intervalMs?: number;
  maxBackoffMs?: number;
  minFocusGapMs?: number;
  resetKey: string;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const isMountedRef = useRef(true);
  const controllerRef = useRef<AutoRevalidator | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Create one controller per resetKey (e.g., token + eventId + albumId)
  useEffect(() => {
    const controller = createAutoRevalidator({
      intervalMs,
      maxBackoffMs,
      minFocusGapMs,
      fetcher: async (ctx) => {
        await fetcherRef.current(ctx);
      },
    });
    controller.setForeground(AppState.currentState === 'active');
    controllerRef.current = controller;

    const appSub = AppState.addEventListener('change', (state) => {
      controller.setForeground(state === 'active');
    });

    return () => {
      appSub.remove();
      controller.stop();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [resetKey, intervalMs, maxBackoffMs, minFocusGapMs]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    if (enabled) {
      controller.start({ immediate: true });
    } else {
      controller.stop();
    }
  }, [enabled, resetKey]);

  const onManualRefresh = useCallback(async () => {
    const controller = controllerRef.current;
    if (!controller) return;
    if (isMountedRef.current) setRefreshing(true);
    try {
      await controller.triggerManual();
    } catch {
      // Errors are surfaced inside fetcher when ctx.manual === true
    } finally {
      if (isMountedRef.current) setRefreshing(false);
    }
  }, []);

  const triggerSilentRefresh = useCallback((force = false) => {
    controllerRef.current?.triggerSilent({ force }).catch(() => {});
  }, []);

  return {
    refreshing,
    onManualRefresh,
    triggerSilentRefresh,
  };
}
