// Background entry: service worker in Chrome, event page in Firefox.
// All listeners are registered synchronously at top level so a restarted
// worker receives the event that woke it.

import { createRouter, type BackgroundRequests } from '../shared/messages';
import { loadSettings } from '../shared/settings';
import { syncCaptureScript } from './capture-script';
import { downloadItems } from './download';
import { onHotkey } from './hotkey';
import { scanTab } from './scan';

chrome.runtime.onMessage.addListener(
  createRouter<BackgroundRequests>({
    MG_SCAN_TAB: ({ tabId }) => scanTab(tabId),
    MG_DOWNLOAD_ITEMS: async ({ tabId, items, pageHost, saveAs, forceMode }) => ({
      ok: true,
      results: await downloadItems(tabId, items, pageHost, { saveAs, forceMode }),
    }),
    MG_GET_SETTINGS: () => loadSettings(),
  }),
);

chrome.commands.onCommand.addListener((command) => {
  void onHotkey(command);
});

// Stream recorder: (re)register on install/update and browser start, and
// whenever the setting is flipped.
chrome.runtime.onInstalled.addListener((details) => {
  void syncCaptureScript(true);
  // First install (not an update): the popup greets with the welcome screen.
  if (details.reason === 'install') void chrome.storage.local.set({ mg_onboarding_pending: true });
});
chrome.runtime.onStartup.addListener(() => {
  void syncCaptureScript();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'mg_capture' in changes) void syncCaptureScript();
});
