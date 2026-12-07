// Registers / unregisters the page-world stream recorder (mse-hook.js)
// according to the "record stream videos" setting. Dynamic registration
// (instead of a manifest content_scripts entry) is what lets the user turn
// it off completely: when the setting is off, nothing is injected anywhere.

import { CAPTURE_EXCLUDE } from '../shared/env';
import { loadSettings } from '../shared/settings';

export const CAPTURE_SCRIPT_ID = 'mg-stream-recorder';
export const CAPTURE_SCRIPT_FILE = 'mse-hook.js';

export function captureScript(): chrome.scripting.RegisteredContentScript {
  return {
    id: CAPTURE_SCRIPT_ID,
    js: [CAPTURE_SCRIPT_FILE],
    matches: ['http://*/*', 'https://*/*'],
    ...(CAPTURE_EXCLUDE.length ? { excludeMatches: [...CAPTURE_EXCLUDE] } : {}),
    // Must run before the page's player creates its MediaSource…
    runAt: 'document_start',
    // …and in the page's own JS world, where that MediaSource lives.
    world: 'MAIN',
    allFrames: false,
    persistAcrossSessions: true,
  };
}

let queue: Promise<void> = Promise.resolve();

/** Brings the registration in line with the setting. `refresh` re-registers (after an update). */
export function syncCaptureScript(refresh = false): Promise<void> {
  // Serialised: install, startup and a settings change can all fire together.
  queue = queue.then(async () => {
    try {
      const { mg_capture: enabled } = await loadSettings();
      const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [CAPTURE_SCRIPT_ID] });
      if (existing.length && (!enabled || refresh)) {
        await chrome.scripting.unregisterContentScripts({ ids: [CAPTURE_SCRIPT_ID] });
        existing.length = 0;
      }
      if (enabled && existing.length === 0) await chrome.scripting.registerContentScripts([captureScript()]);
    } catch (e) {
      // e.g. a browser without MAIN-world scripts — recording just stays off.
      console.warn('Media Grabber: stream recorder not registered —', e);
    }
  });
  return queue;
}
