import { handleMessage } from '../src/messaging/handler';
import { getVault } from '../src/security/vault';
import { LIVE_KEY, forgetTab, type LiveMap } from '../src/modules/deskflow/tabs';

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
    if (alarm.name === IDLE_ALARM) void getVault().lockIfIdle();
  });

  // DeskFlow: forget live tab ids when their tab closes. The saved links are untouched.
  browser.tabs.onRemoved.addListener((tabId) => {
    void (async () => {
      const m = (await browser.storage.session.get(LIVE_KEY))[LIVE_KEY] as LiveMap | undefined;
      if (m && typeof m === 'object') await browser.storage.session.set({ [LIVE_KEY]: forgetTab(m, tabId) });
    })();
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void handleMessage(message, sender).then(sendResponse);
    return true;
  });
});
