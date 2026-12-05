import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';

export type ThemePref = 'light' | 'dark' | 'system';
const KEY = 'prefs.theme';

function apply(pref: ThemePref) {
  const dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
}

/** Theme preference, kept in chrome.storage.local (non-sensitive). Light is the default. */
export function useTheme(): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>('light');
  useEffect(() => {
    void browser.storage.local.get(KEY).then((r) => {
      const p = (r[KEY] as ThemePref | undefined) ?? 'light';
      setPref(p);
      apply(p);
    });
    const onChange = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'local' && changes[KEY]) {
        const p = (changes[KEY].newValue as ThemePref | undefined) ?? 'light';
        setPref(p);
        apply(p);
      }
    };
    browser.storage.onChanged.addListener(onChange);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onMq = () => setPref((p) => (apply(p), p));
    mq.addEventListener('change', onMq);
    return () => {
      browser.storage.onChanged.removeListener(onChange);
      mq.removeEventListener('change', onMq);
    };
  }, []);
  const update = useCallback((p: ThemePref) => {
    setPref(p);
    apply(p);
    void browser.storage.local.set({ [KEY]: p });
  }, []);
  return [pref, update];
}
