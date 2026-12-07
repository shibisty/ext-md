// @vitest-environment node
//
// The muxer is checked two ways: structurally (always), and by having ffmpeg
// decode every produced file end to end (when ffmpeg/ffprobe are installed —
// skipped otherwise, e.g. on a machine without them).

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MuxError, muxCapture, predictContainer, type CapturedStream, type MuxResult } from '../../src/shared/mux';
import { children } from '../../src/shared/mux/mp4-demux';
import { arrange } from '../../src/shared/mux/timeline';
import type { Fragment } from '../../src/shared/mux/types';
import { ID, readHeader } from '../../src/shared/mux/webm-demux';

const FX = resolve(__dirname, '../fixtures');
const load = (name: string) => new Uint8Array(readFileSync(join(FX, name)));
const HAVE_FFMPEG = spawnSync('ffprobe', ['-version']).status === 0 && spawnSync('ffmpeg', ['-version']).status === 0;
const out = mkdtempSync(join(tmpdir(), 'mg-mux-'));

function cat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const res = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    res.set(p, o);
    o += p.length;
  }
  return res;
}

/** fMP4 file → init segment (ftyp+moov) and media segments (moof+mdat). */
function splitMp4(file: Uint8Array): { init: Uint8Array; segments: Uint8Array[] } {
  const boxes = children(file, 0, file.length);
  const firstMoof = boxes.findIndex((b) => b.type === 'moof');
  const segments: Uint8Array[] = [];
  for (let i = firstMoof; i < boxes.length; i++) {
    if (boxes[i]!.type === 'moof') segments.push(file.subarray(boxes[i]!.start, boxes[i + 1]!.end));
  }
  return { init: file.subarray(0, boxes[firstMoof]!.start), segments };
}

/** WebM file → init segment (everything before the first Cluster) and clusters. */
function splitWebm(file: Uint8Array): { init: Uint8Array; segments: Uint8Array[] } {
  let p = 0;
  const starts: number[] = [];
  let end = file.length;
  while (p < file.length) {
    const h = readHeader(file, p)!;
    if (h.id === ID.Segment) {
      p += h.hdr;
      continue;
    }
    if (h.id === ID.Cluster) starts.push(p);
    else if (starts.length && h.id === ID.Cues) end = Math.min(end, p);
    p += h.hdr + h.size;
  }
  const segments = starts.map((s, i) => file.subarray(s, starts[i + 1] ?? end));
  return { init: file.subarray(0, starts[0]), segments };
}

function stream(mime: string, ...parts: Uint8Array[]): CapturedStream {
  return { mime, blob: new Blob(parts as BlobPart[]), marks: [] };
}

interface Probe {
  format: string;
  streams: { codec: string; type: string; frames: number; start: number; duration: number }[];
  decodeErrors: string;
}

async function probe(result: MuxResult, name: string): Promise<Probe> {
  const file = join(out, `${name}.${result.ext}`);
  writeFileSync(file, new Uint8Array(await result.blob.arrayBuffer()));
  const p = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'format=format_name,duration:stream=codec_name,codec_type,nb_read_frames,start_time,duration', '-of', 'json', file]);
  const json = JSON.parse(p.stdout.toString()) as {
    format: { format_name: string; duration: string };
    streams: { codec_name: string; codec_type: string; nb_read_frames: string; start_time: string; duration?: string }[];
  };
  const dec = spawnSync('ffmpeg', ['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-']);
  return {
    format: json.format.format_name,
    streams: json.streams.map((s) => ({
      codec: s.codec_name,
      type: s.codec_type,
      frames: Number(s.nb_read_frames),
      start: Number(s.start_time),
      duration: Number(s.duration ?? json.format.duration),
    })),
    decodeErrors: dec.stderr.toString().trim() + (dec.status === 0 ? '' : ` [exit ${dec.status}]`),
  };
}

const h264 = splitMp4(load('h264.mp4'));
const h264low = splitMp4(load('h264-low.mp4'));
const aac = splitMp4(load('aac.mp4'));
const elst = splitMp4(load('h264-elst.mp4'));
const av1 = splitMp4(load('av1.mp4'));
const opusMp4 = splitMp4(load('opus.mp4'));
const vp9 = splitWebm(load('vp9.webm'));
const opus = splitWebm(load('opus.webm'));

const V_MP4 = 'video/mp4; codecs="avc1.64000c"';
const A_MP4 = 'audio/mp4; codecs="mp4a.40.2"';
const V_WEBM = 'video/webm; codecs="vp09.00.10.08"';
const A_WEBM = 'audio/webm; codecs="opus"';

describe('fixtures', () => {
  it('are split into init + media segments', () => {
    expect(h264.segments.length).toBe(6);
    expect(aac.segments.length).toBeGreaterThanOrEqual(6);
    expect(vp9.segments.length).toBe(6);
    expect(opus.segments.length).toBeGreaterThanOrEqual(6);
  });
});

describe('predictContainer', () => {
  it('follows the same rule as the muxer', () => {
    expect(predictContainer([V_MP4, A_MP4])).toBe('mp4');
    expect(predictContainer([V_WEBM, A_WEBM])).toBe('webm');
    expect(predictContainer(['video/mp4; codecs="av01.0.05M.08"', A_WEBM])).toBe('webm');
    expect(predictContainer([V_MP4, A_WEBM])).toBe('mkv');
    expect(predictContainer(['video/webm'])).toBe('webm');
  });
});

describe('muxCapture → MP4', () => {
  it('H.264 + AAC from separate SourceBuffers become one plain MP4', async () => {
    const result = await muxCapture([stream(V_MP4, h264.init, ...h264.segments), stream(A_MP4, aac.init, ...aac.segments)]);
    expect(result).toMatchObject({ container: 'mp4', ext: 'mp4', mime: 'video/mp4' });
    expect(result.tracks).toEqual([
      { kind: 'video', codec: 'avc1', samples: 180 },
      { kind: 'audio', codec: 'mp4a', samples: expect.any(Number) },
    ]);
    expect(result.durationSec).toBeGreaterThan(5.9);
    expect(result.durationSec).toBeLessThan(6.2);

    // Not fragmented any more: ftyp, moov, mdat — and nothing else.
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    expect(children(bytes, 0, bytes.length).map((b) => b.type)).toEqual(['ftyp', 'moov', 'mdat']);

    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'h264-aac');
    expect(p.decodeErrors).toBe('');
    expect(p.streams.map((s) => [s.type, s.codec])).toEqual([['video', 'h264'], ['audio', 'aac']]);
    expect(p.streams[0]!.frames).toBe(180);
    expect(Math.abs(p.streams[0]!.start)).toBeLessThan(0.1);
    expect(Math.abs(p.streams[1]!.start)).toBeLessThan(0.1);
    expect(p.streams[0]!.duration).toBeCloseTo(6, 1);
    expect(p.streams[1]!.duration).toBeCloseTo(6, 1);
  });

  it('segments appended out of order and twice (seeking, re-buffering) end up once, in order', async () => {
    const [s0, s1, s2, s3, s4, s5] = h264.segments as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
    const result = await muxCapture([
      stream(V_MP4, h264.init, s4, s5, h264.init, s0, s1, s1, s2, s0, s3),
      stream(A_MP4, aac.init, ...[...aac.segments].reverse()),
    ]);
    expect(result.tracks[0]!.samples).toBe(180);
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'shuffled');
    expect(p.decodeErrors).toBe('');
    expect(p.streams[0]!.frames).toBe(180);
    expect(p.streams[1]!.duration).toBeCloseTo(6, 1);
  });

  it('a recording that starts mid-video is rebased to start at 0, audio and video still aligned', async () => {
    const result = await muxCapture([
      stream(V_MP4, h264.init, ...h264.segments.slice(3)),
      stream(A_MP4, aac.init, ...aac.segments.slice(3)),
    ]);
    expect(result.tracks[0]!.samples).toBe(90);
    expect(result.durationSec).toBeGreaterThan(2.9);
    expect(result.durationSec).toBeLessThan(3.3);
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'mid');
    expect(p.decodeErrors).toBe('');
    expect(Math.abs(p.streams[0]!.start)).toBeLessThan(0.1);
    expect(Math.abs(p.streams[0]!.start - p.streams[1]!.start)).toBeLessThan(0.1);
  });

  it('a part that was never recorded is cut out of video and audio alike', async () => {
    const pick = (list: Uint8Array[]) => [list[0]!, list[1]!, list[4]!, list[5]!];
    const result = await muxCapture([stream(V_MP4, h264.init, ...pick(h264.segments)), stream(A_MP4, aac.init, ...pick(aac.segments))]);
    expect(result.tracks[0]!.samples).toBe(120);
    expect(result.durationSec).toBeGreaterThan(3.9);
    expect(result.durationSec).toBeLessThan(4.2);
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'hole');
    expect(p.decodeErrors).toBe('');
    expect(p.streams[0]!.frames).toBe(120);
    // Both tracks are the same length: nothing was stretched over the hole.
    expect(p.streams[0]!.duration).toBeCloseTo(4, 1);
    expect(p.streams[1]!.duration).toBeCloseTo(4, 1);
  });

  it('audio recorded further than video is trimmed to the common part', async () => {
    const result = await muxCapture([stream(V_MP4, h264.init, ...h264.segments.slice(0, 3)), stream(A_MP4, aac.init, ...aac.segments)]);
    expect(result.tracks[0]!.samples).toBe(90);
    expect(result.durationSec).toBeLessThan(3.2);
  });

  it('B-frames with an edit list in the source: no frame lost at the end, start not shifted', async () => {
    const result = await muxCapture([stream(V_MP4, elst.init, ...elst.segments), stream(A_MP4, aac.init, ...aac.segments)]);
    expect(result.tracks[0]!.samples).toBe(180);
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'elst');
    expect(p.decodeErrors).toBe('');
    expect(p.streams[0]!.frames).toBe(180);
    expect(Math.abs(p.streams[0]!.start)).toBeLessThan(0.01);
    expect(p.streams[0]!.duration).toBeCloseTo(6, 1);
  });

  it('video that starts later than audio keeps its delay', async () => {
    // Video from 2 s on, audio from 1 s on → after trimming to the common part both start together.
    const late = await muxCapture([stream(V_MP4, elst.init, ...elst.segments.slice(2)), stream(A_MP4, aac.init, ...aac.segments.slice(2))]);
    expect(late.tracks[0]!.samples).toBe(120);
    if (!HAVE_FFMPEG) return;
    const p = await probe(late, 'late');
    expect(p.decodeErrors).toBe('');
    expect(p.streams[0]!.frames).toBe(120);
    expect(Math.abs(p.streams[0]!.start - p.streams[1]!.start)).toBeLessThan(0.05);
  });

  it('a quality switch (second init segment, other resolution) stays decodable', async () => {
    const result = await muxCapture([
      stream(V_MP4, h264.init, ...h264.segments.slice(0, 3), h264low.init, ...h264low.segments.slice(3)),
      stream(A_MP4, aac.init, ...aac.segments),
    ]);
    expect(result.tracks[0]!.samples).toBe(180);
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'switch');
    expect(p.decodeErrors).toBe('');
    expect(p.streams[0]!.frames).toBe(180);
  });

  it('a segment cut short by abort() is dropped, the rest survives', async () => {
    const cut = h264.segments[2]!.subarray(0, h264.segments[2]!.length - 500);
    const head = cat(h264.init, h264.segments[0]!, h264.segments[1]!, cut);
    const result = await muxCapture([
      {
        mime: V_MP4,
        blob: new Blob([head, h264.segments[3]!, h264.segments[4]!] as BlobPart[]),
        marks: [{ offset: head.length, reset: true, tsOffset: 0 }],
      },
    ]);
    // 0,1 complete; 2 truncated (only its fully present samples are kept); 3,4 complete.
    expect(result.tracks[0]!.samples).toBeGreaterThanOrEqual(120);
    expect(result.tracks[0]!.samples).toBeLessThan(150);
    if (!HAVE_FFMPEG) return;
    expect((await probe(result, 'aborted')).decodeErrors).toBe('');
  });

  it('timestampOffset shifts the segments appended under it', async () => {
    const first = cat(h264.init, ...h264.segments.slice(0, 2));
    const result = await muxCapture([
      {
        mime: V_MP4,
        blob: new Blob([first, ...h264.segments.slice(0, 2)] as BlobPart[]),
        marks: [{ offset: first.length, reset: false, tsOffset: 2 }],
      },
    ]);
    expect(result.tracks[0]!.samples).toBe(120);
    expect(result.durationSec).toBeGreaterThan(3.9);
  });

  it('AV1 + Opus, both in MP4', async () => {
    const result = await muxCapture([
      stream('video/mp4; codecs="av01.0.00M.08"', av1.init, ...av1.segments),
      stream('audio/mp4; codecs="opus"', opusMp4.init, ...opusMp4.segments),
    ]);
    expect(result.container).toBe('mp4');
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'av1-opus');
    expect(p.decodeErrors).toBe('');
    expect(p.streams.map((s) => s.codec)).toEqual(['av1', 'opus']);
    expect(p.streams[0]!.frames).toBe(180);
  });

  it('audio only → .m4a', async () => {
    const result = await muxCapture([stream(A_MP4, aac.init, ...aac.segments)]);
    expect(result).toMatchObject({ ext: 'm4a', mime: 'audio/mp4' });
  });
});

describe('muxCapture → WebM / Matroska', () => {
  it('VP9 + Opus (what YouTube serves) become one WebM', async () => {
    const result = await muxCapture([stream(V_WEBM, vp9.init, ...vp9.segments), stream(A_WEBM, opus.init, ...opus.segments)]);
    expect(result).toMatchObject({ container: 'webm', ext: 'webm', mime: 'video/webm' });
    expect(result.tracks.map((t) => [t.kind, t.codec])).toEqual([['video', 'V_VP9'], ['audio', 'A_OPUS']]);
    expect(result.tracks[0]!.samples).toBe(180);
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'vp9-opus');
    expect(p.decodeErrors).toBe('');
    expect(p.format).toContain('webm');
    expect(p.streams.map((s) => s.codec)).toEqual(['vp9', 'opus']);
    expect(p.streams[0]!.frames).toBe(180);
    expect(p.streams[0]!.duration).toBeCloseTo(6, 1);
    expect(p.streams[1]!.duration).toBeCloseTo(6, 1);
  });

  it('shuffled, duplicated and re-initialised WebM clusters', async () => {
    const [c0, c1, c2, c3, c4, c5] = vp9.segments as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
    const result = await muxCapture([
      stream(V_WEBM, vp9.init, c3, c4, vp9.init, c0, c1, c2, c2, c5),
      stream(A_WEBM, opus.init, ...[...opus.segments].reverse()),
    ]);
    expect(result.tracks[0]!.samples).toBe(180);
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'webm-shuffled');
    expect(p.decodeErrors).toBe('');
    expect(p.streams[0]!.frames).toBe(180);
  });

  it('AV1 in MP4 + Opus in WebM → WebM', async () => {
    const result = await muxCapture([stream('video/mp4; codecs="av01.0.00M.08"', av1.init, ...av1.segments), stream(A_WEBM, opus.init, ...opus.segments)]);
    expect(result.container).toBe('webm');
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'av1mp4-opuswebm');
    expect(p.decodeErrors).toBe('');
    expect(p.streams.map((s) => s.codec)).toEqual(['av1', 'opus']);
    expect(p.streams[0]!.frames).toBe(180);
  });

  it('H.264 + AAC in MP4 next to a WebM track → Matroska with mapped codec configuration', async () => {
    const result = await muxCapture([
      stream(V_MP4, h264.init, ...h264.segments),
      stream(A_MP4, aac.init, ...aac.segments),
      stream(A_WEBM, opus.init, ...opus.segments),
    ]);
    expect(result).toMatchObject({ container: 'mkv', ext: 'mkv', mime: 'video/x-matroska' });
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'mixed');
    expect(p.decodeErrors).toBe('');
    expect(p.streams.map((s) => s.codec)).toEqual(['h264', 'aac', 'opus']);
    expect(p.streams[0]!.frames).toBe(180);
  });

  it('a quality switch survives the trip into Matroska (parameter sets go in-band)', async () => {
    const result = await muxCapture([
      stream(V_MP4, h264.init, ...h264.segments.slice(0, 2), h264low.init, ...h264low.segments.slice(2, 4), h264.init, ...h264.segments.slice(4)),
      stream(A_WEBM, opus.init, ...opus.segments),
    ]);
    expect(result.container).toBe('mkv');
    expect(result.tracks[0]!.samples).toBe(180);
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'switch-mkv');
    expect(p.decodeErrors).toBe('');
    expect(p.streams[0]!.frames).toBe(180);
  });

  it('Opus-in-MP4 gets an OpusHead when it has to go into Matroska', async () => {
    const result = await muxCapture([stream(V_WEBM, vp9.init, ...vp9.segments), stream('audio/mp4; codecs="opus"', opusMp4.init, ...opusMp4.segments)]);
    expect(result.container).toBe('webm');
    if (!HAVE_FFMPEG) return;
    const p = await probe(result, 'vp9-opusmp4');
    expect(p.decodeErrors).toBe('');
    expect(p.streams.map((s) => s.codec)).toEqual(['vp9', 'opus']);
  });
});

describe('muxCapture errors', () => {
  it('nothing recorded', async () => {
    await expect(muxCapture([stream(V_MP4, h264.init)])).rejects.toMatchObject({ code: 'capture-empty' });
    await expect(muxCapture([])).rejects.toBeInstanceOf(MuxError);
  });

  it('refuses encrypted (DRM) tracks', async () => {
    const init = h264.init.slice();
    const at = Buffer.from(init).indexOf('avc1');
    init.set(Buffer.from('encv'), at);
    await expect(muxCapture([stream(V_MP4, init, ...h264.segments)])).rejects.toMatchObject({ code: 'drm-protected' });
  });

  it('survives garbage', async () => {
    const junk = new Uint8Array(5000).map((_, i) => (i * 37) % 256);
    await expect(muxCapture([stream(V_MP4, junk), stream(V_WEBM, junk)])).rejects.toMatchObject({ code: 'capture-empty' });
  });
});

describe('arrange', () => {
  const frag = (seq: number, start: number, end: number, key = true): Fragment => ({
    seq,
    start,
    end,
    samples: Array.from({ length: Math.round((end - start) * 10) }, (_, i) => ({
      off: 0, size: 1, dts: Math.round((start + i / 10) * 1000), pts: 0, dur: 100, key: key && i === 0, sdi: 0,
    })),
  });
  const span = (list: Fragment[]) => list.map((f) => [f.seq, f.start, f.end, f.samples.length]);

  it('sorts by time', () => {
    expect(span(arrange([frag(0, 2, 3), frag(1, 0, 1), frag(2, 1, 2)], 1000))).toEqual([[1, 0, 1, 10], [2, 1, 2, 10], [0, 2, 3, 10]]);
  });
  it('same start: the longer wins, then the later', () => {
    expect(span(arrange([frag(0, 0, 1), frag(1, 0, 2)], 1000))).toEqual([[1, 0, 2, 20]]);
    expect(span(arrange([frag(0, 0, 2), frag(1, 0, 1)], 1000))).toEqual([[0, 0, 2, 20]]);
    expect(span(arrange([frag(0, 0, 1), frag(1, 0, 1)], 1000))).toEqual([[1, 0, 1, 10]]);
  });
  it('drops a fragment fully inside the previous one', () => {
    expect(span(arrange([frag(0, 0, 3), frag(1, 1, 2)], 1000))).toEqual([[0, 0, 3, 30]]);
  });
  it('partial overlap cuts the earlier fragment’s tail', () => {
    expect(span(arrange([frag(0, 0, 2), frag(1, 1.5, 3)], 1000))).toEqual([[0, 0, 1.5, 15], [1, 1.5, 3, 15]]);
  });
  it('…unless the later one does not start on a keyframe', () => {
    expect(span(arrange([frag(0, 0, 2), frag(1, 1.5, 3, false)], 1000))).toEqual([[0, 0, 2, 20]]);
  });
});
