export interface ZirnaGameEventPayload {
  type: 'ZIRNA_GAME_EVENT';
  moduleId: string;
  activityName?: string;
  score: number;
  maxScore: number;
  completed?: boolean;
}

/**
 * Allows embedded games (?embed=<moduleId> or external backend-hosted bundles)
 * to report score and completion events to the parent IframeGamePlayer shell.
 */
export function emitGameEventToParent(payload: Omit<ZirnaGameEventPayload, 'type'>): void {
  if (typeof window === 'undefined' || window.parent === window) return;
  try {
    window.parent.postMessage(
      {
        type: 'ZIRNA_GAME_EVENT',
        ...payload,
      } satisfies ZirnaGameEventPayload,
      window.location.origin
    );
  } catch {
    // Ignore cross-origin postMessage restrictions when hosted externally
  }
}
