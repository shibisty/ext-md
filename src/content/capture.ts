// Content-script side of stream recording: asks the page-world recorder
// (src/hook) what it holds for a blob: URL, and turns a recording into a real
// file (muxed, with sound) behind an ordinary blob: URL that every download
// path already knows how to handle.

import { CHANNEL, type HookCaptureInfo, type HookInfoResponse, type HookRequest, type HookStream, type HookTakeResponse } from '../hook/protocol';
import { MuxError, muxCapture, outputType, predictContainer, type CapturedStream } from '../shared/mux';
import { DRM_PROTECTED, STREAM_UNAVAILABLE, type CaptureInfo } from '../shared/types';

/** First contact: is there a recorder on this page at all? */
const FIRST_TIMEOUT_MS = 2500;
/** Once it has answered, a slow reply only means the page's main thread is busy. */
const KNOWN_TIMEOUT_MS = 20_000;
const ABSENT_RECHECK_MS = 30_000;
const KEEP_MS = 10 * 60_000;

let recorderSeen = false;
let absentUntil = 0;

function ask<T>(op: HookRequest['op'], urls: string[]): Promise<T | null> {
  // No recorder on this page (recording off, or the page was open before the
  // extension was installed) → nobody answers. Don't make every download
  // wait for the timeout again.
  if (!recorderSeen && Date.now() < absentUntil) return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(
      () => {
        channel.port1.close();
        if (!recorderSeen) absentUntil = Date.now() + ABSENT_RECHECK_MS;
        resolve(null);
      },
      recorderSeen ? KNOWN_TIMEOUT_MS : FIRST_TIMEOUT_MS,
    );
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.close();
      recorderSeen = true;
      // The answer was created in the page's JS world. Cloning it gives this
      // script its own objects (Blobs are cloned by reference, not copied) —
      // in Firefox that avoids working through cross-world wrappers.
      let data: unknown = event.data;
      try {
        data = structuredClone(data);
      } catch {
        /* use as is */
      }
      resolve(data as T);
    };
    const request: HookRequest = { channel: CHANNEL, op, urls };
    window.postMessage(request, '*', [channel.port2]);
  });
}

// The reply crosses from the page's world, and the page itself could have
// sent it. Everything is checked before use; anything odd counts as "no recording".

const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export function validInfo(x: unknown): HookCaptureInfo | null {
  const i = x as HookCaptureInfo | null;
  if (!i || typeof i !== 'object') return null;
  if (!isNumber(i.bytes) || i.bytes <= 0 || !isNumber(i.coveredSec)) return null;
  if (!Array.isArray(i.mimes) || i.mimes.length > 16 || !i.mimes.every((m) => typeof m === 'string' && m.length < 300)) return null;
  if (i.durationSec !== null && !isNumber(i.durationSec)) return null;
  return {
    bytes: i.bytes,
    mimes: [...i.mimes],
    coveredSec: Math.max(0, i.coveredSec),
    durationSec: i.durationSec,
    truncated: i.truncated === true,
  };
}

export function validStreams(x: unknown): CapturedStream[] | null {
  if (!Array.isArray(x) || x.length === 0 || x.length > 16) return null;
  const out: CapturedStream[] = [];
  for (const s of x as HookStream[]) {
    if (!s || typeof s.mime !== 'string' || !(s.blob instanceof Blob) || !Array.isArray(s.marks) || s.marks.length > 100_000) return null;
    const marks = [];
    for (const m of s.marks) {
      if (!m || !isNumber(m.offset) || !isNumber(m.tsOffset)) return null;
      marks.push({ offset: m.offset, reset: m.reset === true, tsOffset: m.tsOffset });
    }
    out.push({ mime: s.mime, blob: s.blob, marks, sequence: s.sequence === true });
  }
  return out;
}

export function describeCapture(info: HookCaptureInfo): CaptureInfo {
  const container = predictContainer(info.mimes);
  const hasVideo = info.mimes.some((m) => m.startsWith('video/'));
  return {
    bytes: info.bytes,
    coveredSec: info.coveredSec,
    durationSec: info.durationSec,
    mime: outputType(container, hasVideo).mime,
    truncated: info.truncated,
  };
}

/** Recording status for each blob: URL (null = nothing recorded). Never throws. */
export async function captureInfo(urls: string[]): Promise<(CaptureInfo | null)[]> {
  if (urls.length === 0) return [];
  const res = await ask<HookInfoResponse>('info', urls);
  const list = Array.isArray(res?.info) ? res.info : [];
  return urls.map((_, i) => {
    try {
      const info = validInfo(list[i]);
      return info ? describeCapture(info) : null;
    } catch {
      return null;
    }
  });
}

export interface Materialized {
  url: string;
  mime: string;
  ext: string;
  size: number;
}

interface CacheEntry {
  bytes: number;
  file: Promise<Materialized>;
  settled: boolean;
}

const cache = new Map<string, CacheEntry>();

/** A built file is released a while after its last use — never while someone may still be reading it. */
function expire(sourceUrl: string, entry: CacheEntry): void {
  setTimeout(() => {
    if (cache.get(sourceUrl) === entry) cache.delete(sourceUrl);
    entry.file.then((f) => URL.revokeObjectURL(f.url)).catch(() => {});
  }, KEEP_MS);
}

/**
 * If `url` is a MediaSource URL with a recording, builds the file and returns
 * a blob: URL for it; returns null for any other URL. A build in progress is
 * shared by everyone who asks meanwhile; a finished one is reused until more
 * has been recorded.
 */
export async function materialize(url: string): Promise<Materialized | null> {
  if (!url.startsWith('blob:')) return null;
  const pending = cache.get(url);
  if (pending && !pending.settled) return pending.file;

  const taken = await ask<HookTakeResponse>('take', [url]);
  const info = validInfo(taken?.info);
  const streams = validStreams(taken?.streams);
  if (!info || !streams) return null;

  const cached = cache.get(url);
  if (cached && (!cached.settled || cached.bytes === info.bytes)) return cached.file;

  const entry: CacheEntry = {
    bytes: info.bytes,
    settled: false,
    file: muxCapture(streams).then(
      (result) => ({ url: URL.createObjectURL(result.blob), mime: result.mime, ext: result.ext, size: result.blob.size }),
      (e: unknown) => {
        throw new Error(e instanceof MuxError && e.code === 'drm-protected' ? DRM_PROTECTED : STREAM_UNAVAILABLE);
      },
    ),
  };
  // A superseded file keeps its own expiry: a download may still be reading it.
  cache.set(url, entry);
  entry.file.then(
    () => {
      entry.settled = true;
      expire(url, entry);
    },
    () => {
      entry.settled = true;
      if (cache.get(url) === entry) cache.delete(url);
    },
  );
  return entry.file;
}
