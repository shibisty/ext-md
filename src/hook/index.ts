// Page-world ("MAIN") recorder, injected at document_start on pages where
// stream recording is enabled.
//
// Sites like YouTube and Instagram don't give the <video> a file: the player
// downloads small pieces and feeds them to a MediaSource, and the element's
// blob: URL has no bytes behind it. The only way to save such a video is to
// keep a copy of every piece as the player hands it over — which is all this
// script does. It never changes what the page sees: each wrapped method
// calls the original first and returns its result untouched.
//
// Kept deliberately small — parsing and muxing live in the content script,
// which asks for the recorded bytes only when the user downloads.

import { CHANNEL, type HookInfoResponse, type HookRequest, type HookTakeResponse } from './protocol';
import { createRecorder } from './recorder';

function install(): void {
  const g = window as unknown as { __mediaGrabberHook?: boolean };
  if (g.__mediaGrabberHook) return;
  const MS = window.MediaSource;
  const SB = window.SourceBuffer;
  if (typeof MS !== 'function' || typeof SB !== 'function') return;
  Object.defineProperty(g, '__mediaGrabberHook', { value: true });

  const recorder = createRecorder({
    attachedUrls: () => {
      const urls = new Set<string>();
      document.querySelectorAll('video, audio').forEach((el) => {
        const m = el as HTMLMediaElement;
        if (m.currentSrc) urls.add(m.currentSrc);
        if (m.src) urls.add(m.src);
      });
      return urls;
    },
    durationOf: (source) => {
      try {
        const d = (source as MediaSource).duration;
        return Number.isFinite(d) && d > 0 ? d : null;
      } catch {
        return null;
      }
    },
  });

  // A player that is closed without any further MSE activity would otherwise
  // keep its recording until the tab goes away.
  let sweeping = false;
  const startSweeping = (): void => {
    if (sweeping) return;
    sweeping = true;
    setInterval(() => quietly(() => recorder.prune()), 60_000);
  };

  /** Recording is best effort: it must never throw into the page. */
  const quietly = (fn: () => void): void => {
    try {
      fn();
    } catch {
      /* ignore */
    }
  };

  const addSourceBuffer = MS.prototype.addSourceBuffer;
  MS.prototype.addSourceBuffer = function (this: MediaSource, ...args: [string]) {
    const sb = addSourceBuffer.apply(this, args);
    quietly(() => {
      recorder.addTrack(this, sb, String(args[0]));
      startSweeping();
      sb.addEventListener('updateend', () =>
        quietly(() => {
          const ranges: [number, number][] = [];
          const b = sb.buffered; // throws once the buffer is removed from its MediaSource
          for (let i = 0; i < b.length; i++) ranges.push([b.start(i), b.end(i)]);
          recorder.buffered(sb, ranges);
        }),
      );
    });
    return sb;
  };

  const appendBuffer = SB.prototype.appendBuffer;
  SB.prototype.appendBuffer = function (this: SourceBuffer, ...args: [BufferSource]) {
    // Throws (QuotaExceededError, InvalidStateError) when the data is not
    // accepted — then nothing is recorded and the player's retry isn't doubled.
    const result = appendBuffer.apply(this, args);
    quietly(() => recorder.append(this, args[0], this.timestampOffset, this.mode === 'sequence'));
    return result;
  };

  const abort = SB.prototype.abort;
  SB.prototype.abort = function (this: SourceBuffer) {
    const result = abort.apply(this);
    quietly(() => recorder.reset(this));
    return result;
  };

  if (typeof SB.prototype.changeType === 'function') {
    const changeType = SB.prototype.changeType;
    SB.prototype.changeType = function (this: SourceBuffer, ...args: [string]) {
      const result = changeType.apply(this, args);
      quietly(() => recorder.reset(this, String(args[0])));
      return result;
    };
  }

  const createObjectURL = URL.createObjectURL;
  URL.createObjectURL = function (this: unknown, ...args: [Blob | MediaSource]) {
    const url = createObjectURL.apply(URL, args);
    quietly(() => {
      if (args[0] instanceof MS) recorder.attach(args[0], url);
    });
    return url;
  };

  // The content script asks through one window message carrying a
  // MessagePort; the answer goes back on the port, invisible to the page.
  window.addEventListener(
    'message',
    (event) => {
      const req = event.data as HookRequest | null;
      if (event.source !== window || !req || req.channel !== CHANNEL) return;
      const port = event.ports[0];
      if (!port) return;
      event.stopImmediatePropagation();
      try {
        if (req.op === 'info') {
          const res: HookInfoResponse = { info: req.urls.map((u) => recorder.info(u)) };
          port.postMessage(res);
        } else {
          const url = req.urls[0] ?? '';
          const res: HookTakeResponse = { streams: recorder.take(url), info: recorder.info(url) };
          port.postMessage(res);
        }
      } catch {
        port.postMessage({ info: [], streams: null });
      }
    },
    true,
  );
}

try {
  install();
} catch {
  /* never break the page */
}
