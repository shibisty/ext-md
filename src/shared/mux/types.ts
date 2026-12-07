// Shared types of the capture muxer. Everything in this folder is pure
// (Blob + typed arrays only) so it runs in a content script and in Node tests.

/** A point in a captured byte stream where the SourceBuffer's parser state changed. */
export interface StreamMark {
  /** Byte offset in the stream at which the mark applies. */
  offset: number;
  /** true: abort()/changeType() — an unfinished segment before this point is discarded by the browser. */
  reset: boolean;
  /** SourceBuffer.timestampOffset (seconds) in effect from this point on. */
  tsOffset: number;
}

/** Everything one SourceBuffer was fed, in append order. */
export interface CapturedStream {
  mime: string;
  blob: Blob;
  marks: StreamMark[];
  /** SourceBuffer.mode === 'sequence': timestamps follow append order, not the media's own. */
  sequence?: boolean;
}

export interface Sample {
  /** Payload location inside the source stream. */
  off: number;
  size: number;
  /** Decode / presentation time in track ticks (Track.scale per second), absolute media time. */
  dts: number;
  pts: number;
  /** Duration in ticks; 0 = unknown. */
  dur: number;
  key: boolean;
  /** MP4: index into Track.entries. */
  sdi: number;
  /** Bytes to write in front of the payload (in-band parameter sets on a quality switch). */
  prefix?: Uint8Array;
  /** WebM: the block's original flags byte (lacing, invisible, discardable). */
  flags?: number;
  /** WebM BlockGroup: raw sibling elements of the Block (BlockDuration, DiscardPadding…). */
  extra?: Uint8Array;
}

/** One media segment of one track (an fMP4 traf or a WebM cluster). */
export interface Fragment {
  /** Append order across the whole capture. */
  seq: number;
  /** Decode-time range in seconds. */
  start: number;
  end: number;
  samples: Sample[];
}

export interface Track {
  /** Index of the CapturedStream the samples live in. */
  src: number;
  kind: 'video' | 'audio';
  origin: 'mp4' | 'webm';
  /** Ticks per second. */
  scale: number;
  fragments: Fragment[];
  /** Short codec name: MP4 sample entry type (avc1, av01, mp4a, Opus…) or Matroska CodecID. */
  codec: string;

  // --- MP4 origin ---
  /** Distinct stsd sample entries seen (one per quality the player switched through). */
  entries: Uint8Array[];
  /** Last 52 bytes of the source tkhd: layer, alternate group, volume, matrix, width, height. */
  tkhdTail?: Uint8Array;
  /** Source mdhd language + pre_defined (4 bytes). */
  mdhdLang?: Uint8Array;
  /** Source hdlr box, verbatim. */
  hdlr?: Uint8Array;
  /** Edit-list media_time of the source track, in ticks. */
  mediaTime: number;

  // --- WebM origin ---
  /** Raw children of the source TrackEntry, minus TrackNumber/TrackUID. */
  entryRaw?: Uint8Array;
}

export type Container = 'mp4' | 'webm' | 'mkv';

export interface MuxResult {
  blob: Blob;
  container: Container;
  mime: string;
  ext: string;
  durationSec: number;
  tracks: { kind: 'video' | 'audio'; codec: string; samples: number }[];
}

export type MuxErrorCode = 'capture-empty' | 'drm-protected' | 'unsupported';

export class MuxError extends Error {
  constructor(readonly code: MuxErrorCode, detail?: string) {
    super(code);
    this.name = 'MuxError';
    if (detail) this.detail = detail;
  }
  detail?: string;
}

/** tsOffset in effect at a stream offset. */
export function tsOffsetAt(marks: StreamMark[], offset: number): number {
  let value = 0;
  for (const m of marks) {
    if (m.offset > offset) break;
    value = m.tsOffset;
  }
  return value;
}

/** [start, end) byte ranges between parser resets. */
export function sections(marks: StreamMark[], size: number): { start: number; end: number }[] {
  const cuts = [0, ...marks.filter((m) => m.reset && m.offset > 0 && m.offset < size).map((m) => m.offset), size];
  const out: { start: number; end: number }[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    if (cuts[i + 1]! > cuts[i]!) out.push({ start: cuts[i]!, end: cuts[i + 1]! });
  }
  return out;
}
