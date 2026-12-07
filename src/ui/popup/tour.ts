// First-run welcome: accessibility preferences first (so the rest is shown
// the way the person needs it), then a short tour of the window. Also
// reachable later from Settings → "Show the welcome tour again".
//
// The overlay is a modal dialog: focus stays inside the card, Escape skips,
// arrow keys and Enter move between steps, and step changes are announced.

import { t } from '../../shared/i18n';
import { saveSetting } from '../../shared/settings';
import type { Settings } from '../../shared/types';
import { renderA11yControls } from '../a11y';

export interface TourStep {
  /** Element to point at; null = centred card. */
  target: string | null;
  titleKey: string;
  textKey: string;
}

export const TOUR_STEPS: TourStep[] = [
  { target: null, titleKey: 'welcomeTitle', textKey: 'welcomeText' },
  { target: '#tabs', titleKey: 'tourFiltersTitle', textKey: 'tourFiltersText' },
  { target: '#tableArea', titleKey: 'tourTableTitle', textKey: 'tourTableText' },
  { target: '#downloadBtn', titleKey: 'tourDownloadTitle', textKey: 'tourDownloadText' },
  { target: '.topbar-actions', titleKey: 'tourToolbarTitle', textKey: 'tourToolbarText' },
];

const GAP = 10;
const MARGIN = 8;

/**
 * Vertical position of the card: below the target if it fits, else above it,
 * else wherever it overlaps the target least — always inside the viewport.
 */
export function placeCard(target: { top: number; bottom: number } | null, cardHeight: number, viewportHeight: number): number {
  const max = Math.max(MARGIN, viewportHeight - cardHeight - MARGIN);
  if (!target) return Math.max(MARGIN, Math.min(max, (viewportHeight - cardHeight) / 2));
  if (target.bottom + GAP + cardHeight + MARGIN <= viewportHeight) return target.bottom + GAP;
  if (target.top - GAP - cardHeight >= MARGIN) return target.top - GAP - cardHeight;
  const below = viewportHeight - target.bottom;
  return below >= target.top ? max : MARGIN;
}

export interface OnboardingOptions {
  settings: Settings;
  /** Called when an accessibility preference is changed on the welcome step. */
  onSettings(next: Settings): void;
  onDone(): void;
}

let active: (() => void) | null = null;

export function isOnboardingActive(): boolean {
  return active !== null;
}

export function startOnboarding(options: OnboardingOptions): void {
  active?.();
  let settings = { ...options.settings };
  let index = 0;
  let spotlight: HTMLElement | null = null;
  const previousFocus = document.activeElement as HTMLElement | null;

  const overlay = document.createElement('div');
  overlay.className = 'tour-overlay';
  const card = document.createElement('div');
  card.className = 'tour-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', 'tourTitle');
  card.setAttribute('aria-describedby', 'tourText');

  const title = document.createElement('h2');
  title.id = 'tourTitle';
  const text = document.createElement('p');
  text.id = 'tourText';
  text.setAttribute('aria-live', 'polite');
  const prefs = document.createElement('div');
  const footer = document.createElement('div');
  footer.className = 'tour-footer';
  const counter = document.createElement('span');
  counter.className = 'tour-counter';
  const skip = document.createElement('button');
  skip.className = 'text-btn';
  skip.id = 'tourSkip';
  const back = document.createElement('button');
  back.className = 'secondary-btn';
  back.id = 'tourBack';
  const next = document.createElement('button');
  next.className = 'primary-btn';
  next.id = 'tourNext';
  footer.append(counter, skip, back, next);
  card.append(title, text, prefs, footer);
  overlay.appendChild(card);

  renderA11yControls(prefs, settings, (key, value) => {
    settings = { ...settings, [key]: value };
    void saveSetting(key, value as Settings[typeof key]);
    options.onSettings(settings);
    // The window has just changed size or density — keep the card in place.
    requestAnimationFrame(position);
  });

  const clearSpotlight = (): void => {
    spotlight?.classList.remove('tour-target');
    spotlight = null;
  };

  function position(): void {
    // Everything is measured against the overlay (which covers the window) in
    // one coordinate space, then converted to CSS pixels: with the interface
    // size setting the page is zoomed and the two no longer coincide.
    const frame = overlay.getBoundingClientRect();
    const cssHeight = parseFloat(getComputedStyle(overlay).height) || frame.height;
    const k = frame.height / cssHeight || 1;
    const rect = spotlight?.getBoundingClientRect();
    const target = rect ? { top: rect.top - frame.top, bottom: rect.bottom - frame.top } : null;
    const top = placeCard(target, card.getBoundingClientRect().height, frame.height);
    card.style.top = `${top / k}px`;
  }

  function show(i: number): void {
    index = i;
    const step = TOUR_STEPS[i]!;
    const last = i === TOUR_STEPS.length - 1;
    clearSpotlight();
    spotlight = step.target ? document.querySelector<HTMLElement>(step.target) : null;
    spotlight?.classList.add('tour-target');
    spotlight?.scrollIntoView?.({ block: 'nearest' });
    overlay.classList.toggle('tour-dim', !spotlight);

    title.textContent = t(step.titleKey);
    text.textContent = t(step.textKey);
    prefs.classList.toggle('hidden', i !== 0);
    counter.textContent = t('tourStep', [String(i + 1), String(TOUR_STEPS.length)]);
    skip.textContent = t('tourSkip');
    skip.classList.toggle('hidden', last);
    back.textContent = t('tourBack');
    back.classList.toggle('hidden', i === 0);
    next.textContent = t(last ? 'tourDone' : i === 0 ? 'tourStart' : 'tourNext');
    position();
    next.focus();
  }

  function finish(): void {
    if (active !== finish) return;
    active = null;
    clearSpotlight();
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', position);
    document.documentElement.classList.remove('tour-active');
    overlay.remove();
    void chrome.storage.local.remove(ONBOARDING_FLAG);
    previousFocus?.focus?.();
    options.onDone();
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish();
    } else if (e.key === 'ArrowRight' && !isField(e.target)) {
      if (index < TOUR_STEPS.length - 1) show(index + 1);
    } else if (e.key === 'ArrowLeft' && !isField(e.target)) {
      if (index > 0) show(index - 1);
    } else if (e.key === 'Tab') {
      // Keep focus inside the dialog.
      const items = [...card.querySelectorAll<HTMLElement>('button, input')].filter((el) => el.offsetParent !== null);
      const first = items[0];
      const lastItem = items[items.length - 1];
      if (!first || !lastItem) return;
      const current = document.activeElement;
      if (e.shiftKey && (current === first || !card.contains(current))) {
        e.preventDefault();
        lastItem.focus();
      } else if (!e.shiftKey && (current === lastItem || !card.contains(current))) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  next.addEventListener('click', () => (index === TOUR_STEPS.length - 1 ? finish() : show(index + 1)));
  back.addEventListener('click', () => show(index - 1));
  skip.addEventListener('click', finish);

  active = finish;
  document.documentElement.classList.add('tour-active');
  document.body.appendChild(overlay);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', position);
  show(0);
}

/** Radio buttons use the arrow keys themselves. */
function isField(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement;
}

/** Set by the background on first install; cleared when the welcome is finished or skipped. */
export const ONBOARDING_FLAG = 'mg_onboarding_pending';

export async function onboardingPending(): Promise<boolean> {
  try {
    return (await chrome.storage.local.get(ONBOARDING_FLAG))[ONBOARDING_FLAG] === true;
  } catch {
    return false;
  }
}
