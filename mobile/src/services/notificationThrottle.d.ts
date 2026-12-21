export interface NotificationPayload {
  eventTitle: string;
  syncPaused: boolean;
  pendingCount?: number;
  statusText?: string;
}

export interface NotificationDispatcher {
  dispatch(
    payload: NotificationPayload,
    options?: { force?: boolean }
  ): Promise<{ status: 'sent' | 'deduped' | 'throttled' | 'coalesced'; signature: string }>;
  reset(): void;
  getState(): { lastSentSignature: string | null; lastSentAt: number; hasPending: boolean };
}

export interface ActionDeduplicator {
  shouldProcess(actionId: string, responseKey?: string | null): boolean;
  reset(): void;
}

export declare function buildNotificationSignature(payload: NotificationPayload): string;

export declare function createNotificationDispatcher(config: {
  send: (payload: NotificationPayload) => Promise<void> | void;
  minIntervalMs?: number;
  nowFn?: () => number;
  setTimer?: (fn: () => void, ms: number) => any;
  clearTimer?: (id: any) => void;
}): NotificationDispatcher;

export declare function createActionDeduplicator(config?: {
  windowMs?: number;
  nowFn?: () => number;
}): ActionDeduplicator;
