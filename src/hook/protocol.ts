// Protocol between the page-world recorder (hook) and the content script.
// Requests travel as one window.postMessage carrying a MessagePort; the
// answer comes back on that port, so the page never sees it.

import type { StreamMark } from '../shared/mux/types';

export const CHANNEL = '__media_grabber_capture__';

export interface HookRequest {
  channel: typeof CHANNEL;
  op: 'info' | 'take';
  urls: string[];
}

/** What has been recorded for one blob: URL (one MediaSource). */
export interface HookCaptureInfo {
  bytes: number;
  /** MIME type each SourceBuffer was created with. */
  mimes: string[];
  /** Seconds of media that have been buffered at some point (video track if there is one). */
  coveredSec: number;
  /** MediaSource.duration, null for live streams / unknown. */
  durationSec: number | null;
  /** Recording stopped because the memory budget was reached. */
  truncated: boolean;
}

export interface HookStream {
  mime: string;
  blob: Blob;
  marks: StreamMark[];
  sequence: boolean;
}

export interface HookInfoResponse {
  info: (HookCaptureInfo | null)[];
}

export interface HookTakeResponse {
  streams: HookStream[] | null;
  info: HookCaptureInfo | null;
}
