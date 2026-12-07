// Accessibility preferences: applied as data-* attributes on <html> (the CSS
// does the rest) and edited through one set of controls that is shared by
// the settings view, the options page and the first-run welcome screen.

import { t } from '../shared/i18n';
import type { A11yScale, Settings } from '../shared/types';

export type A11ySettings = Pick<Settings, 'mg_a11y_scale' | 'mg_a11y_contrast' | 'mg_a11y_motion' | 'mg_a11y_targets'>;

export const A11Y_SCALES: A11yScale[] = [100, 115, 130];

function flag(root: HTMLElement, name: string, value: string | null): void {
  if (value === null) root.removeAttribute(name);
  else root.setAttribute(name, value);
}

/** Reflects the preferences on the document root. */
export function applyA11y(s: A11ySettings, root: HTMLElement = document.documentElement): void {
  flag(root, 'data-scale', s.mg_a11y_scale === 100 ? null : String(s.mg_a11y_scale));
  flag(root, 'data-contrast', s.mg_a11y_contrast ? 'high' : null);
  flag(root, 'data-motion', s.mg_a11y_motion ? 'reduce' : null);
  flag(root, 'data-targets', s.mg_a11y_targets ? 'large' : null);
}

export interface A11yControls {
  fill(settings: A11ySettings): void;
}

let instances = 0;

/**
 * Builds the controls inside `container`. Every change is applied to the page
 * at once and handed to `save`. Labels carry data-i18n, so localizeDom()
 * re-labels them when the language changes.
 */
export function renderA11yControls(
  container: HTMLElement,
  initial: A11ySettings,
  save: <K extends keyof A11ySettings>(key: K, value: A11ySettings[K]) => void,
): A11yControls {
  let current: A11ySettings = { ...initial };
  const group = `a11y-scale-${++instances}`;
  container.replaceChildren();
  container.classList.add('a11y-controls');

  const change = <K extends keyof A11ySettings>(key: K, value: A11ySettings[K]): void => {
    current = { ...current, [key]: value };
    applyA11y(current);
    save(key, value);
  };

  // Interface size: three radio buttons presented as one segmented control.
  const scale = document.createElement('fieldset');
  scale.className = 'a11y-scale';
  const legend = document.createElement('legend');
  legend.dataset.i18n = 'a11yScaleLabel';
  legend.textContent = t('a11yScaleLabel');
  scale.appendChild(legend);
  const radios = A11Y_SCALES.map((value) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = group;
    input.value = String(value);
    input.addEventListener('change', () => {
      if (input.checked) change('mg_a11y_scale', value);
    });
    const text = document.createElement('span');
    text.textContent = `${value}%`;
    label.append(input, text);
    scale.appendChild(label);
    return input;
  });
  container.appendChild(scale);

  const toggle = (key: 'mg_a11y_contrast' | 'mg_a11y_motion' | 'mg_a11y_targets', titleKey: string, descKey: string) => {
    const label = document.createElement('label');
    label.className = 's-radio';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.a11y = key;
    input.addEventListener('change', () => change(key, input.checked));
    const body = document.createElement('span');
    const strong = document.createElement('strong');
    strong.dataset.i18n = titleKey;
    strong.textContent = t(titleKey);
    const small = document.createElement('small');
    small.dataset.i18n = descKey;
    small.textContent = t(descKey);
    body.append(strong, small);
    label.append(input, body);
    container.appendChild(label);
    return input;
  };
  const contrast = toggle('mg_a11y_contrast', 'a11yContrastLabel', 'a11yContrastDesc');
  const motion = toggle('mg_a11y_motion', 'a11yMotionLabel', 'a11yMotionDesc');
  const targets = toggle('mg_a11y_targets', 'a11yTargetsLabel', 'a11yTargetsDesc');

  const fill = (s: A11ySettings): void => {
    current = { ...s };
    for (const r of radios) r.checked = Number(r.value) === s.mg_a11y_scale;
    contrast.checked = s.mg_a11y_contrast;
    motion.checked = s.mg_a11y_motion;
    targets.checked = s.mg_a11y_targets;
  };
  fill(initial);
  return { fill };
}
