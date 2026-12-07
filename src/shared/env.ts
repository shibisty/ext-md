// Build target is fixed at compile time (vite --mode chrome|firefox).
declare global {
  const __TARGET__: 'chrome' | 'firefox';
  /** Match patterns the stream recorder must never run on (store build). */
  const __CAPTURE_EXCLUDE__: readonly string[];
}

export const TARGET = __TARGET__;
export const CAPTURE_EXCLUDE: readonly string[] = __CAPTURE_EXCLUDE__;
export const IS_FIREFOX = TARGET === 'firefox';

/** Firefox-only `browser.sidebarAction`, typed loosely (not in @types/chrome). */
export interface SidebarAction {
  open(): Promise<void>;
  close(): Promise<void>;
  isOpen(details?: object): Promise<boolean>;
}

export function sidebarAction(): SidebarAction | undefined {
  const g = globalThis as unknown as { browser?: { sidebarAction?: SidebarAction } };
  return g.browser?.sidebarAction;
}
