import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { getVault, VAULT_SESSION_KEY, type VaultStatus } from '../security/vault';

/** Live vault status. Reacts to lock/unlock in any extension page. */
export function useVaultStatus(): { status: VaultStatus | 'loading'; refresh: () => void } {
  const [status, setStatus] = useState<VaultStatus | 'loading'>('loading');
  const refresh = useCallback(() => {
    void getVault()
      .status()
      .then(setStatus, () => setStatus('locked'));
  }, []);
  useEffect(() => {
    refresh();
    const onChange = (changes: Record<string, unknown>, area: string) => {
      if (area === 'session' && VAULT_SESSION_KEY in changes) refresh();
    };
    browser.storage.onChanged.addListener(onChange);
    return () => browser.storage.onChanged.removeListener(onChange);
  }, [refresh]);
  return { status, refresh };
}

/** Postpones the idle lock while the user is interacting with this page. */
export function useActivityTouch(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let last = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - last < 30_000) return;
      last = now;
      void getVault().touch();
    };
    const events = ['pointerdown', 'keydown', 'wheel'] as const;
    for (const e of events) window.addEventListener(e, onActivity, { passive: true });
    onActivity();
    return () => {
      for (const e of events) window.removeEventListener(e, onActivity);
    };
  }, [enabled]);
}
