// The recorder's bookkeeping, free of any browser hooks so it can be tested
// on its own: which bytes each SourceBuffer was fed, in what order, under
// which timestampOffset, and where the parser was reset.

import type { StreamMark } from '../shared/mux/types';
import type { HookCaptureInfo, HookStream } from './protocol';

/** Pending chunks are sealed into a Blob at this size — Blob data lives outside the JS heap. */
export const SEAL_BYTES = 4 << 20;
/** Total kept per page. Beyond it the least recently fed recordings are dropped. */
export const BUDGET_BYTES = 2 * 1024 ** 3;
export const DETACHED_GRACE_MS = 60_000;
export const PRUNE_EVERY_MS = 30_000;

interface TrackRec {
  capture: Capture;
  mime: string;
  parts: Blob[];
  pending: Uint8Array[];
  pendingBytes: number;
  size: number;
  marks: StreamMark[];
  tsOffset: number;
  sequence: boolean;
  /** Union of every range that has ever been buffered, seconds. */
  covered: [number, number][];
}

interface Capture {
  source: object;
  urls: Set<string>;
  tracks: TrackRec[];
  bytes: number;
  created: number;
  lastAppend: number;
  stopped: boolean;
}

export interface RecorderOptions {
  now?: () => number;
  /** blob: URLs currently used by media elements in the page. */
  attachedUrls?: () => Set<string>;
  budgetBytes?: number;
  sealBytes?: number;
  /** MediaSource.duration of a source, or null. */
  durationOf?: (source: object) => number | null;
}

export interface Recorder {
  /** A SourceBuffer was created on `source`. */
  addTrack(source: object, buffer: object, mime: string): void;
  /** `data` was accepted by appendBuffer(). */
  append(buffer: object, data: unknown, timestampOffset: number, sequenceMode: boolean): void;
  /** abort() / changeType(): an unfinished segment before this point is discarded. */
  reset(buffer: object, newMime?: string): void;
  /** The buffer's `buffered` ranges after an append finished. */
  buffered(buffer: object, ranges: [number, number][]): void;
  /** createObjectURL(source) returned `url`. */
  attach(source: object, url: string): void;
  info(url: string): HookCaptureInfo | null;
  take(url: string): HookStream[] | null;
  prune(): void;
  totalBytes(): number;
}

export function createRecorder(options: RecorderOptions = {}): Recorder {
  const now = options.now ?? Date.now;
  const budget = options.budgetBytes ?? BUDGET_BYTES;
  const sealAt = options.sealBytes ?? SEAL_BYTES;

  const captures = new Map<object, Capture>();
  const byUrl = new Map<string, Capture>();
  const records = new WeakMap<object, TrackRec>();
  let total = 0;
  let lastPrune = 0;

  const captureOf = (source: object): Capture => {
    let c = captures.get(source);
    if (!c) {
      const t = now();
      c = { source, urls: new Set(), tracks: [], bytes: 0, created: t, lastAppend: t, stopped: false };
      captures.set(source, c);
    }
    return c;
  };

  const drop = (c: Capture): void => {
    captures.delete(c.source);
    for (const url of c.urls) if (byUrl.get(url) === c) byUrl.delete(url);
    total -= c.bytes;
    c.stopped = true;
    for (const t of c.tracks) {
      t.parts = [];
      t.pending = [];
    }
  };

  /** Forget recordings whose player is gone (SPA navigation, feed scrolled away). */
  const prune = (): void => {
    const t = now();
    lastPrune = t;
    const attached = options.attachedUrls?.() ?? new Set<string>();
    for (const c of [...captures.values()]) {
      const inUse = [...c.urls].some((u) => attached.has(u));
      if (!inUse && t - c.lastAppend > DETACHED_GRACE_MS && t - c.created > DETACHED_GRACE_MS) drop(c);
    }
  };

  const enforceBudget = (active: Capture): void => {
    if (total <= budget) return;
    const others = [...captures.values()].filter((c) => c !== active).sort((a, b) => a.lastAppend - b.lastAppend);
    for (const c of others) {
      if (total <= budget) return;
      drop(c);
    }
    // One recording alone is over budget: keep what we have, stop adding to it.
    if (total > budget) active.stopped = true;
  };

  const mark = (t: TrackRec, reset: boolean): void => {
    const last = t.marks[t.marks.length - 1];
    if (last && last.offset === t.size) {
      last.reset = last.reset || reset;
      last.tsOffset = t.tsOffset;
    } else {
      t.marks.push({ offset: t.size, reset, tsOffset: t.tsOffset });
    }
  };

  const infoOf = (c: Capture | undefined): HookCaptureInfo | null => {
    if (!c || c.bytes === 0) return null;
    const seconds = (t: TrackRec) => t.covered.reduce((n, r) => n + (r[1] - r[0]), 0);
    const fed = c.tracks.filter((t) => t.size > 0);
    const video = fed.filter((t) => t.mime.startsWith('video/'));
    const basis = video.length ? video : fed;
    return {
      bytes: c.bytes,
      mimes: fed.map((t) => t.mime),
      coveredSec: Math.max(0, ...basis.map(seconds)),
      durationSec: options.durationOf?.(c.source) ?? null,
      truncated: c.stopped,
    };
  };

  return {
    addTrack(source, buffer, mime) {
      const capture = captureOf(source);
      const t: TrackRec = {
        capture, mime, parts: [], pending: [], pendingBytes: 0, size: 0, marks: [], tsOffset: 0, sequence: false, covered: [],
      };
      capture.tracks.push(t);
      records.set(buffer, t);
    },

    append(buffer, data, timestampOffset, sequenceMode) {
      const t = records.get(buffer);
      if (!t || t.capture.stopped) return;
      let bytes: Uint8Array;
      // toString instead of instanceof: the buffer may come from another frame's realm.
      if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      else if (Object.prototype.toString.call(data) === '[object ArrayBuffer]') bytes = new Uint8Array(data as ArrayBuffer);
      else return;
      if (bytes.length === 0) return;

      const offset = Number(timestampOffset) || 0;
      if (offset !== t.tsOffset) {
        t.tsOffset = offset;
        mark(t, false);
      }
      if (sequenceMode) t.sequence = true;

      // A private copy: the page is free to reuse its buffer after the call.
      t.pending.push(bytes.slice());
      t.pendingBytes += bytes.length;
      t.size += bytes.length;
      if (t.pendingBytes >= sealAt) {
        t.parts.push(new Blob(t.pending as BlobPart[]));
        t.pending = [];
        t.pendingBytes = 0;
      }

      const c = t.capture;
      c.bytes += bytes.length;
      c.lastAppend = now();
      total += bytes.length;
      enforceBudget(c);
      if (c.lastAppend - lastPrune > PRUNE_EVERY_MS) prune();
    },

    reset(buffer, newMime) {
      const t = records.get(buffer);
      if (!t) return;
      mark(t, true);
      // Remember every container the buffer has held, e.g. "video/mp4…|video/webm…".
      if (newMime && !t.mime.includes(newMime)) t.mime = `${t.mime}|${newMime}`;
    },

    buffered(buffer, ranges) {
      const t = records.get(buffer);
      if (!t) return;
      const all = [...t.covered, ...ranges].sort((a, b) => a[0] - b[0]);
      const merged: [number, number][] = [];
      for (const r of all) {
        const last = merged[merged.length - 1];
        if (last && r[0] <= last[1] + 0.05) last[1] = Math.max(last[1], r[1]);
        else merged.push([r[0], r[1]]);
      }
      t.covered = merged;
    },

    attach(source, url) {
      const c = captureOf(source);
      c.urls.add(url);
      byUrl.set(url, c);
      prune();
    },

    info(url) {
      if (now() - lastPrune > PRUNE_EVERY_MS) prune();
      return infoOf(byUrl.get(url));
    },

    take(url) {
      const c = byUrl.get(url);
      if (!c) return null;
      return c.tracks
        .filter((t) => t.size > 0)
        .map((t) => ({
          mime: t.mime,
          blob: new Blob([...t.parts, ...t.pending] as BlobPart[]),
          marks: t.marks.map((m) => ({ ...m })),
          sequence: t.sequence,
        }));
    },

    prune,
    totalBytes: () => total,
  };
}
