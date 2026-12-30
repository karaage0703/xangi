/** Execution keys are shared by Web ingress and the native chat adapters. */
const held = new Map<string, 'agent-completion' | undefined>();
const waiters = new Map<string, Set<() => void>>();
const reservationListeners = new Set<() => void>();

export function subscribeConversationReservations(listener: () => void): () => void {
  reservationListeners.add(listener);
  return () => reservationListeners.delete(listener);
}

function notifyReservationChange(): void {
  for (const listener of reservationListeners) {
    try {
      listener();
    } catch {
      // Observers must not prevent a conversation from acquiring or releasing its reservation.
    }
  }
}

export function conversationBusy(key: string, includeThreads = false): boolean {
  return (
    held.has(key) || (includeThreads && [...held.keys()].some((item) => item.startsWith(key + ':')))
  );
}

export function isAgentReviewActive(key: string): boolean {
  return held.get(key) === 'agent-completion';
}

export function reserveConversation(
  key: string,
  source?: 'agent-completion'
): (() => void) | undefined {
  if (held.has(key)) return undefined;
  held.set(key, source);
  notifyReservationChange();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held.delete(key);
    for (const wake of waiters.get(key) ?? []) wake();
    waiters.delete(key);
    notifyReservationChange();
  };
}

export async function waitForConversation(key: string): Promise<() => void> {
  for (;;) {
    const release = reserveConversation(key);
    if (release) return release;
    await new Promise<void>((resolve) => {
      const listeners = waiters.get(key) ?? new Set();
      listeners.add(resolve);
      waiters.set(key, listeners);
    });
  }
}
