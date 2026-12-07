// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { captureScript, syncCaptureScript } from '../../src/background/capture-script';
import { validInfo, validStreams } from '../../src/content/capture';
import { DETACHED_GRACE_MS, createRecorder } from '../../src/hook/recorder';
import type { CaptureInfo } from '../../src/shared/types';
import { buildItems, recordedLabel, sizeLabel, streamHint } from '../../src/ui/popup/state';

const bytes = (n: number, fill = 1) => new Uint8Array(n).fill(fill);
const text = async (b: Blob) => [...new Uint8Array(await b.arrayBuffer())].join('');

describe('recorder', () => {
  it('keeps what each buffer was fed, in order, as private copies', async () => {
    const r = createRecorder({ sealBytes: 4 });
    const ms = {};
    const video = {};
    const audio = {};
    r.addTrack(ms, video, 'video/mp4; codecs="avc1"');
    r.addTrack(ms, audio, 'audio/mp4; codecs="mp4a"');
    r.attach(ms, 'blob:a');

    const reused = Uint8Array.of(1, 2, 3);
    r.append(video, reused, 0, false);
    reused.fill(9); // the page reuses its buffer
    r.append(video, Uint8Array.of(4, 5).buffer, 0, false); // ArrayBuffer, crosses the seal size
    r.append(video, new DataView(Uint8Array.of(0, 6, 7, 0).buffer, 1, 2), 0, false); // a view with an offset
    r.append(audio, Uint8Array.of(8), 0, false);
    r.append(video, 'not bytes', 0, false);
    r.append(video, new Uint8Array(0), 0, false);
    r.append({}, bytes(5), 0, false); // a buffer we never saw

    const streams = r.take('blob:a')!;
    expect(streams.map((s) => s.mime)).toEqual(['video/mp4; codecs="avc1"', 'audio/mp4; codecs="mp4a"']);
    expect(await text(streams[0]!.blob)).toBe('1234567');
    expect(await text(streams[1]!.blob)).toBe('8');
    expect(r.info('blob:a')).toMatchObject({ bytes: 8, truncated: false });
    expect(r.take('blob:other')).toBeNull();
    expect(r.info('blob:other')).toBeNull();
  });

  it('marks parser resets and timestampOffset changes at the right byte', () => {
    const r = createRecorder();
    const ms = {};
    const sb = {};
    r.addTrack(ms, sb, 'video/webm');
    r.attach(ms, 'blob:a');
    r.append(sb, bytes(10), 0, false);
    r.reset(sb); // abort()
    r.append(sb, bytes(5), 0, false);
    r.append(sb, bytes(5), 30, false); // timestampOffset changed before this append
    r.reset(sb, 'video/mp4'); // changeType()
    r.reset(sb); // twice at the same place → one mark
    expect(r.take('blob:a')![0]).toMatchObject({
      mime: 'video/webm|video/mp4',
      sequence: false,
      marks: [
        { offset: 10, reset: true, tsOffset: 0 },
        { offset: 15, reset: false, tsOffset: 30 },
        { offset: 20, reset: true, tsOffset: 30 },
      ],
    });
  });

  it('reports how much of the video has been buffered (video track, merged ranges)', () => {
    const r = createRecorder({ durationOf: () => 100 });
    const ms = {};
    const v = {};
    const a = {};
    r.addTrack(ms, v, 'video/webm');
    r.addTrack(ms, a, 'audio/webm');
    r.attach(ms, 'blob:a');
    r.append(v, bytes(1), 0, false);
    r.append(a, bytes(1), 0, false);
    r.buffered(v, [[0, 10]]);
    r.buffered(v, [[5, 20], [50, 60]]); // later: the player evicted 0–5, we still have it
    r.buffered(v, [[60.01, 70]]);
    r.buffered(a, [[0, 90]]);
    expect(r.info('blob:a')).toMatchObject({ coveredSec: 40, durationSec: 100 });
  });

  it('forgets recordings whose player is gone, but not ones still attached or still being fed', () => {
    let now = 0;
    let attached = new Set<string>(['blob:old']);
    const r = createRecorder({ now: () => now, attachedUrls: () => attached });
    const oldMs = {};
    const oldSb = {};
    r.addTrack(oldMs, oldSb, 'video/webm');
    r.attach(oldMs, 'blob:old');
    r.append(oldSb, bytes(100), 0, false);

    now += DETACHED_GRACE_MS * 2;
    r.prune();
    expect(r.info('blob:old')).not.toBeNull(); // still used by a <video>

    attached = new Set(['blob:new']); // SPA navigation: the player made a new MediaSource
    const newMs = {};
    r.attach(newMs, 'blob:new');
    expect(r.info('blob:old')).toBeNull();
    expect(r.totalBytes()).toBe(0);
    r.append(oldSb, bytes(10), 0, false); // late append to a dropped recording is ignored
    expect(r.totalBytes()).toBe(0);
  });

  it('stays within the memory budget: oldest recordings go first, a lone oversized one stops', () => {
    let now = 0;
    const r = createRecorder({ now: () => ++now, budgetBytes: 100, attachedUrls: () => new Set(['blob:1', 'blob:2']) });
    const [m1, s1, m2, s2] = [{}, {}, {}, {}];
    r.addTrack(m1, s1, 'video/webm');
    r.attach(m1, 'blob:1');
    r.addTrack(m2, s2, 'video/webm');
    r.attach(m2, 'blob:2');
    r.append(s1, bytes(60), 0, false);
    r.append(s2, bytes(60), 0, false); // over budget → blob:1 (least recently fed) is dropped
    expect(r.info('blob:1')).toBeNull();
    expect(r.info('blob:2')).toMatchObject({ bytes: 60, truncated: false });
    r.append(s2, bytes(60), 0, false); // alone and over budget → kept, but recording stops
    expect(r.info('blob:2')).toMatchObject({ bytes: 120, truncated: true });
    r.append(s2, bytes(60), 0, false);
    expect(r.info('blob:2')!.bytes).toBe(120);
  });
});

describe('replies from the page world are validated', () => {
  const info = { bytes: 10, mimes: ['video/webm'], coveredSec: 3, durationSec: 6, truncated: false };
  it('accepts well-formed data', () => {
    expect(validInfo(info)).toEqual(info);
    expect(validInfo({ ...info, durationSec: null })).toMatchObject({ durationSec: null });
    const blob = new Blob(['x']);
    expect(validStreams([{ mime: 'video/webm', blob, marks: [{ offset: 0, reset: true, tsOffset: 0 }], sequence: false }])).toEqual([
      { mime: 'video/webm', blob, marks: [{ offset: 0, reset: true, tsOffset: 0 }], sequence: false },
    ]);
  });
  it('rejects anything a hostile page might send instead', () => {
    for (const bad of [null, 'x', {}, { ...info, bytes: NaN }, { ...info, mimes: 'video/webm' }, { ...info, mimes: [1] }, { ...info, durationSec: 'long' }, { ...info, bytes: 0 }]) {
      expect(validInfo(bad)).toBeNull();
    }
    const blob = new Blob(['x']);
    for (const bad of [null, [], 'x', [{ mime: 'a', blob: 'not a blob', marks: [] }], [{ mime: 1, blob, marks: [] }], [{ mime: 'a', blob, marks: [{ offset: 'x' }] }], [{ mime: 'a', blob }]]) {
      expect(validStreams(bad)).toBeNull();
    }
  });
});

describe('recorder registration', () => {
  it('describes a page-world document_start script for all sites', () => {
    expect(captureScript()).toMatchObject({
      id: 'mg-stream-recorder',
      js: ['mse-hook.js'],
      matches: ['http://*/*', 'https://*/*'],
      runAt: 'document_start',
      world: 'MAIN',
      allFrames: false,
    });
    expect(captureScript()).not.toHaveProperty('excludeMatches');
  });

  it('follows the setting', async () => {
    let registered: string[] = [];
    const scripting = chromeMock.scripting as unknown as Record<string, unknown>;
    scripting.getRegisteredContentScripts = async () => registered.map((id) => ({ id }));
    scripting.registerContentScripts = async (list: { id: string }[]) => {
      registered.push(...list.map((s) => s.id));
    };
    scripting.unregisterContentScripts = async () => {
      registered = [];
    };

    await syncCaptureScript();
    expect(registered).toEqual(['mg-stream-recorder']);
    await syncCaptureScript(); // already there
    await syncCaptureScript(true); // refresh after an update
    expect(registered).toEqual(['mg-stream-recorder']);

    await chrome.storage.local.set({ mg_capture: false });
    await syncCaptureScript();
    expect(registered).toEqual([]);

    scripting.registerContentScripts = async () => {
      throw new Error('world MAIN not supported');
    };
    await chrome.storage.local.set({ mg_capture: true });
    await expect(syncCaptureScript()).resolves.toBeUndefined();
  });
});

describe('stream rows in the table', () => {
  const capture = (patch: Partial<CaptureInfo> = {}): CaptureInfo => ({
    bytes: 1000, coveredSec: 65, durationSec: 200, mime: 'video/webm', truncated: false, ...patch,
  });
  const video = { source: 'video' as const, width: 1280, height: 720, poster: null, duration: 200, isBlob: true };
  const scan = (videos: Parameters<typeof buildItems>[0]['videos']) => ({ pageUrl: '', pageTitle: '', images: [], externalSheets: [], videos });

  it('labels the recorded part', () => {
    expect(recordedLabel(capture())).toBe('1:05 / 3:20');
    expect(recordedLabel(capture({ durationSec: null }))).toBe('1:05');
    expect(recordedLabel(capture({ coveredSec: 300 }))).toBe('3:20 / 3:20');
    expect(sizeLabel({ type: 'video', width: 1280, height: 720, duration: 200, capture: capture() })).toBe('1280×720 · ⏺ 1:05 / 3:20');
  });

  it('format and default selection', () => {
    const items = buildItems(
      scan([
        { ...video, url: 'blob:https://a/1', capture: capture(), mime: 'video/webm' },
        { ...video, url: 'blob:https://a/2', capture: null },
        { ...video, url: 'blob:https://a/3', capture: capture({ mime: 'video/mp4' }), mime: 'video/mp4', drm: true },
        { ...video, url: 'blob:https://a/4', capture: capture({ mime: 'video/x-matroska' }), mime: 'video/x-matroska' },
      ]),
      null,
    );
    expect(items.map((i) => [i.format, i.selected])).toEqual([['WEBM', true], ['STREAM', true], ['DRM', false], ['MKV', true]]);
    expect(items.map((i) => streamHint(i)?.key)).toEqual(['captureHint', 'streamFormatHint', 'drmHint', 'captureHint']);
  });

  it('hints', () => {
    expect(streamHint({ format: 'WEBM', capture: capture() })).toEqual({ key: 'captureHint', subs: ['1:05', '3:20'] });
    expect(streamHint({ format: 'WEBM', capture: capture({ durationSec: null }) })).toEqual({ key: 'captureHintLive', subs: ['1:05'] });
    expect(streamHint({ format: 'WEBM', capture: capture({ truncated: true }) })).toEqual({ key: 'captureTruncatedHint' });
    expect(streamHint({ format: 'JPG' })).toBeNull();
  });
});
