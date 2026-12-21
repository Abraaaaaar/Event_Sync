export interface AutoRevalidator {
  start(options?: { immediate?: boolean }): void;
  stop(): void;
  setForeground(isForeground: boolean): void;
  triggerSilent(options?: { force?: boolean }): Promise<{ skipped?: boolean; debounced?: boolean; coalesced?: boolean; ok?: boolean }>;
  triggerManual(): Promise<{ coalesced?: boolean; ok?: boolean }>;
  getState(): {
    active: boolean;
    foreground: boolean;
    inFlight: boolean;
    hasTimer: boolean;
    consecutiveFailures: number;
    nextDelayMs: number;
  };
}

export declare function createAutoRevalidator(config: {
  fetcher: (ctx: { manual: boolean }) => Promise<void>;
  intervalMs?: number;
  maxBackoffMs?: number;
  minFocusGapMs?: number;
  nowFn?: () => number;
  setTimer?: (fn: () => void, ms: number) => any;
  clearTimer?: (id: any) => void;
}): AutoRevalidator;
