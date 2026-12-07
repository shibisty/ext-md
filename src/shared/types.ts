export type MediaType = 'image' | 'video';

/** Where a media URL was discovered on the page. */
export type MediaSource = 'img' | 'css-background' | 'video' | 'css-file' | 'network';

export interface FoundImage {
  url: string;
  source: MediaSource;
  width: number | null;
  height: number | null;
  alt: string;
  /** data-mg-id of the DOM element (for hover highlight), when known. */
  mgId?: string;
}

export interface FoundVideo {
  url: string;
  source: MediaSource;
  width: number | null;
  height: number | null;
  /** true when width/height is the element's on-screen box, not the real video size. */
  approxSize?: boolean;
  poster: string | null;
  duration: number | null;
  isBlob: boolean;
  mgId?: string;
  /** Stream (MediaSource) videos: what has been recorded so far; null = nothing. */
  capture?: CaptureInfo | null;
  /** MIME of the file a download will produce, when known ahead of time. */
  mime?: string;
  /** Encrypted media (EME) is attached to the element — cannot be saved. */
  drm?: boolean;
}

/** State of a stream recording, as shown in the table. */
export interface CaptureInfo {
  bytes: number;
  /** Seconds of the video recorded so far. */
  coveredSec: number;
  /** Full length of the video; null for live streams. */
  durationSec: number | null;
  /** MIME of the file that will be produced. */
  mime: string;
  /** Recording stopped: the per-page memory budget was reached. */
  truncated: boolean;
}

export interface ScanData {
  pageUrl: string;
  pageTitle: string;
  images: FoundImage[];
  videos: FoundVideo[];
  /** Cross-origin stylesheets the page could not read — fetched by the background. */
  externalSheets: string[];
}

/** Minimal description of a file to download, as passed popup → background. */
export interface DownloadItem {
  url: string;
  type: MediaType;
  mime?: string | null;
}

export interface DownloadResult {
  url: string;
  ok: boolean;
  error?: string;
  downloadId?: number;
  native?: boolean;
}

export type DownloadMode = 'downloads' | 'zip' | 'directory';
export type ThemeSetting = 'system' | 'light' | 'dark';
/** 'auto' (follow the browser) or a locale code from shared/locales.ts. */
export type LangSetting = string;

export interface Settings {
  mg_download_mode: DownloadMode;
  mg_subfolder: string;
  mg_lang: LangSetting;
  mg_theme: ThemeSetting;
  /** Record stream videos (MediaSource) on pages as they play. */
  mg_capture: boolean;
  /** Accessibility: interface size in percent. */
  mg_a11y_scale: A11yScale;
  /** Accessibility: stronger text and borders. */
  mg_a11y_contrast: boolean;
  /** Accessibility: no animations (on top of the system preference). */
  mg_a11y_motion: boolean;
  /** Accessibility: larger buttons, checkboxes and rows. */
  mg_a11y_targets: boolean;
}

export type A11yScale = 100 | 115 | 130;

/** Error code used across content/background/UI for blobs the browser won't hand over (MSE streams). */
export const STREAM_UNAVAILABLE = 'stream-unavailable';
/** The video is DRM-protected; nothing can be saved. */
export const DRM_PROTECTED = 'drm-protected';
/** A file too large to preview inline. */
export const TOO_LARGE = 'too-large';

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
