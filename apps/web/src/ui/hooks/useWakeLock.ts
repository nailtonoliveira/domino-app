import { useEffect } from 'preact/hooks';

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

/**
 * Keeps the screen awake via the Screen Wake Lock API while `active` is true.
 * Re-acquires on `visibilitychange` and gracefully no-ops when unsupported.
 */
export function useWakeLock(active = true): void {
  useEffect(() => {
    if (!active) return;
    if (typeof navigator === 'undefined' || typeof document === 'undefined') return;

    const wakeLockApi = (navigator as NavigatorWithWakeLock).wakeLock;
    if (!wakeLockApi || typeof wakeLockApi.request !== 'function') {
      return;
    }

    let cancelled = false;
    let sentinel: WakeLockSentinelLike | null = null;

    const handleRelease = (): void => {
      sentinel = null;
    };

    const requestLock = async (): Promise<void> => {
      if (cancelled || document.visibilityState === 'hidden') return;
      if (sentinel && !sentinel.released) return;

      try {
        const nextSentinel = await wakeLockApi.request('screen');
        if (cancelled) {
          await nextSentinel.release().catch(() => {});
          return;
        }
        sentinel = nextSentinel;
        sentinel.addEventListener?.('release', handleRelease);
      } catch {
        // Ignore permission/battery-saver/unsupported rejections.
      }
    };

    const handleVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') {
        void requestLock();
      }
    };

    void requestLock();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (sentinel) {
        sentinel.removeEventListener?.('release', handleRelease);
        void sentinel.release().catch(() => {});
        sentinel = null;
      }
    };
  }, [active]);
}
