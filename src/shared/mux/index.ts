// Entry point of the capture muxer: captured SourceBuffer streams in, one
// playable file out.
//
//   all tracks fMP4            → .mp4  (ordinary MP4, moov first)
//   any WebM track, web codecs → .webm (VP8/VP9/AV1 + Opus/Vorbis)
//   any WebM track otherwise   → .mkv

import { children, demuxMp4, type4, type DemuxContext } from './mp4-demux';
import { muxMp4, type PreparedTrack } from './mp4-mux';
import { muxMkv } from './mkv-mux';
import { arrange, collapse } from './timeline';
import { concat } from './reader';
import { MuxError, type CapturedStream, type Container, type Fragment, type MuxResult, type Track } from './types';
import { demuxWebm } from './webm-demux';

export { MuxError } from './types';
export type { CapturedStream, Container, MuxResult, StreamMark } from './types';

const WEB_CODEC = /^(vp0?[89]|av01|av1|opus|vorbis|v_vp[89]|v_av1|a_opus|a_vorbis)/i;

function originOfMime(mime: string): 'mp4' | 'webm' | null {
  if (/webm|matroska/i.test(mime)) return 'webm';
  if (/mp4|quicktime|iso/i.test(mime)) return 'mp4';
  return null;
}

export function pickContainer(tracks: { origin: 'mp4' | 'webm'; codec: string }[]): Container {
  if (tracks.every((t) => t.origin === 'mp4')) return 'mp4';
  return tracks.every((t) => WEB_CODEC.test(t.codec)) ? 'webm' : 'mkv';
}

/** What muxCapture will produce for SourceBuffers created with these MIME types (best guess before parsing). */
export function predictContainer(mimes: string[]): Container {
  return pickContainer(
    mimes.map((mime) => {
      const origin = originOfMime(mime) ?? 'mp4';
      const codecs = /codecs\s*=\s*"?([^";]+)/i.exec(mime)?.[1]?.split(',').map((c) => c.trim()) ?? [];
      const web = codecs.length ? codecs.every((c) => WEB_CODEC.test(c)) : origin === 'webm';
      return { origin, codec: web ? 'vp9' : 'other' };
    }),
  );
}

export function outputType(container: Container, hasVideo: boolean): { mime: string; ext: string } {
  if (container === 'mp4') return hasVideo ? { mime: 'video/mp4', ext: 'mp4' } : { mime: 'audio/mp4', ext: 'm4a' };
  if (container === 'webm') return { mime: hasVideo ? 'video/webm' : 'audio/webm', ext: 'webm' };
  return hasVideo ? { mime: 'video/x-matroska', ext: 'mkv' } : { mime: 'audio/x-matroska', ext: 'mka' };
}

async function sniffOrigin(blob: Blob): Promise<'mp4' | 'webm'> {
  const b = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 ? 'webm' : 'mp4';
}

/**
 * H.264 / HEVC keep their parameter sets (SPS/PPS/VPS) in the sample entry.
 * Returns them as length-prefixed NAL units, ready to be put in front of a
 * keyframe — how a quality switch is carried in a Matroska track, which has
 * room for only one codec configuration.
 */
export function parameterSets(entry: Uint8Array): { lengthSize: number; nals: Uint8Array } | null {
  const type = type4(entry, 4);
  const box = children(entry, 86, entry.length).find((b) => b.type === (type.startsWith('avc') ? 'avcC' : 'hvcC'));
  if (!box) return null;
  const c = entry.subarray(box.body, box.end);
  const units: Uint8Array[] = [];
  let lengthSize: number;
  let p: number;
  const take = (count: number): boolean => {
    for (let i = 0; i < count; i++) {
      if (p + 2 > c.length) return false;
      const len = (c[p]! << 8) | c[p + 1]!;
      p += 2;
      if (p + len > c.length) return false;
      units.push(c.subarray(p, p + len));
      p += len;
    }
    return true;
  };
  if (type.startsWith('avc')) {
    if (c.length < 7) return null;
    lengthSize = (c[4]! & 3) + 1;
    p = 6;
    if (!take(c[5]! & 0x1f)) return null;
    if (p >= c.length || !take(c[p++]!)) return null;
  } else {
    if (c.length < 23) return null;
    lengthSize = (c[21]! & 3) + 1;
    const arrays = c[22]!;
    p = 23;
    for (let i = 0; i < arrays; i++) {
      if (p + 3 > c.length) return null;
      const count = (c[p + 1]! << 8) | c[p + 2]!;
      p += 3;
      if (!take(count)) return null;
    }
  }
  const parts: Uint8Array[] = [];
  for (const u of units) {
    const len = new Uint8Array(lengthSize);
    for (let i = 0, n = u.length; i < lengthSize; i++, n = Math.floor(n / 256)) len[lengthSize - 1 - i] = n % 256;
    parts.push(len, u);
  }
  return { lengthSize, nals: concat(parts) };
}

const PARAMETER_SET_CODECS = new Set(['avc1', 'avc3', 'hvc1', 'hev1']);

/**
 * A Matroska track holds one codec configuration, but an MP4-origin track
 * may have been recorded in several qualities. For H.264/HEVC every keyframe
 * gets its quality's parameter sets in-band; for anything else that can't
 * switch in-band (AAC) only the quality most of the recording is in is kept.
 */
function fitToMatroska(p: { track: Track; fragments: Fragment[] }): void {
  const { track } = p;
  if (track.origin !== 'mp4' || track.entries.length < 2) return;
  if (PARAMETER_SET_CODECS.has(track.codec)) {
    const sets = track.entries.map(parameterSets);
    if (sets.every((s) => s && s.lengthSize === sets[0]!.lengthSize)) {
      for (const f of p.fragments) for (const s of f.samples) if (s.key) s.prefix = sets[s.sdi]!.nals;
      return;
    }
  } else if (track.codec !== 'mp4a') {
    return; // AV1, VP9: configuration travels with the keyframes already
  }
  const seconds = new Map<number, number>();
  for (const f of p.fragments) seconds.set(f.samples[0]!.sdi, (seconds.get(f.samples[0]!.sdi) ?? 0) + f.end - f.start);
  const best = [...seconds.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  p.fragments = p.fragments.filter((f) => f.samples[0]!.sdi === best);
  track.entries = [track.entries[best]!];
  for (const f of p.fragments) for (const s of f.samples) s.sdi = 0;
}

export async function muxCapture(streams: CapturedStream[]): Promise<MuxResult> {
  const ctx: DemuxContext = { tracks: new Map(), nextSeq: 0 };
  for (const [i, stream] of streams.entries()) {
    if (stream.blob.size === 0) continue;
    const origin = originOfMime(stream.mime) ?? (await sniffOrigin(stream.blob));
    if (origin === 'webm') await demuxWebm(stream, i, ctx);
    else await demuxMp4(stream, i, ctx);
  }

  const prepared: (PreparedTrack & { fragments: ReturnType<typeof arrange> })[] = [];
  for (const track of ctx.tracks.values()) {
    const fragments = arrange(track.fragments, track.scale);
    if (fragments.length) prepared.push({ track, fragments, samples: [] });
  }
  if (prepared.length === 0) throw new MuxError('capture-empty');
  prepared.sort((a, b) => Number(b.track.kind === 'video') - Number(a.track.kind === 'video'));

  const container = pickContainer(prepared.map((p) => p.track));
  if (container !== 'mp4') prepared.forEach(fitToMatroska);
  // Parts that were never recorded are cut out of every track alike.
  collapse(prepared).forEach((samples, i) => (prepared[i]!.samples = samples));

  const startOf = (p: PreparedTrack) => {
    let min = Infinity;
    for (const s of p.samples) min = Math.min(min, s.pts);
    return (min - p.track.mediaTime) / p.track.scale;
  };
  const start = Math.min(...prepared.map(startOf));
  const hasVideo = prepared.some((p) => p.track.kind === 'video');
  const { mime, ext } = outputType(container, hasVideo);
  const blobs = streams.map((s) => s.blob);
  const blob =
    container === 'mp4'
      ? muxMp4(prepared, blobs, start, mime)
      : await muxMkv(prepared, blobs, start, container === 'webm' ? 'webm' : 'matroska', mime);

  let end = start;
  for (const p of prepared) {
    const last = p.samples[p.samples.length - 1]!;
    end = Math.max(end, (last.dts + last.dur - p.track.mediaTime) / p.track.scale);
  }
  return {
    blob,
    container,
    mime,
    ext,
    durationSec: Math.max(0, end - start),
    tracks: prepared.map((p) => ({ kind: p.track.kind, codec: p.track.codec, samples: p.samples.length })),
  };
}
