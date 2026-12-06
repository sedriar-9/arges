import { handleMessage } from '../src/messaging/handler';
import { getVault } from '../src/security/vault';
import { LIVE_KEY, forgetTab, type LiveMap } from '../src/modules/deskflow/tabs';
import { chromeWatchDeps, runChecks, updateBadge } from '../src/modules/portalwatch/runner';
import { getWatchRules } from '../src/modules/portalwatch/rules';

let watching = false;
/** PortalWatch: read eligible rules from already-open pages. Skipped while the vault is locked. */
async function watchTick(): Promise<void> {
  if (watching) return;
  watching = true;
  try {
    if ((await getVault().status()) !== 'unlocked') return;
    const rules = getWatchRules();
    const r = await runChecks(chromeWatchDeps(rules));
    if (r.events.length || r.checked.length) await updateBadge(rules);
  } catch {
    // A failed run is retried on the next alarm; rule health records per-rule failures.
  } finally {
    watching = false;
  }
}

const IDLE_ALARM = 'vault-idle-check';

/**
 * MV3 service worker: event-driven only, no keepalive. It holds no keys; it
 * checks the idle timeout once a minute and answers typed messages.
 */
export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => {
    void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
  });

  void browser.alarms.create(IDLE_ALARM, { periodInMinutes: 1 });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === IDLE_ALARM) void getVault().lockIfIdle().then((locked) => (locked ? undefined : watchTick()));
  });

  // DeskFlow: forget live tab ids when their tab closes. The saved links are untouched.
  browser.tabs.onRemoved.addListener((tabId) => {
    void (async () => {
      const m = (await browser.storage.session.get(LIVE_KEY))[LIVE_KEY] as LiveMap | undefined;
      if (m && typeof m === 'object') await browser.storage.session.set({ [LIVE_KEY]: forgetTab(m, tabId) });
    })();
  });

  browser.notifications?.onClicked.addListener((id) => {
    if (!id.startsWith('arges-watch-')) return;
    void browser.notifications.clear(id);
    void browser.tabs.create({ url: browser.runtime.getURL('/app.html#/portalwatch') });
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void handleMessage(message, sender).then(sendResponse);
    return true;
  });
});
