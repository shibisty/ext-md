import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, normalizeSettings } from '../../src/shared/settings';
import { applyA11y, renderA11yControls, type A11ySettings } from '../../src/ui/a11y';
import { TOUR_STEPS, placeCard } from '../../src/ui/popup/tour';

const base: A11ySettings = { mg_a11y_scale: 100, mg_a11y_contrast: false, mg_a11y_motion: false, mg_a11y_targets: false };

describe('accessibility settings', () => {
  it('defaults are off and invalid stored values are ignored', () => {
    expect(DEFAULT_SETTINGS).toMatchObject(base);
    expect(normalizeSettings({ mg_a11y_scale: 200, mg_a11y_contrast: 'yes', mg_a11y_motion: 1 })).toMatchObject(base);
    expect(normalizeSettings({ mg_a11y_scale: 130, mg_a11y_contrast: true, mg_a11y_motion: true, mg_a11y_targets: true })).toMatchObject({
      mg_a11y_scale: 130, mg_a11y_contrast: true, mg_a11y_motion: true, mg_a11y_targets: true,
    });
  });

  it('applyA11y sets and clears the attributes the CSS keys on', () => {
    const root = document.createElement('html');
    applyA11y({ mg_a11y_scale: 115, mg_a11y_contrast: true, mg_a11y_motion: true, mg_a11y_targets: true }, root);
    expect([root.dataset.scale, root.dataset.contrast, root.dataset.motion, root.dataset.targets]).toEqual(['115', 'high', 'reduce', 'large']);
    applyA11y(base, root);
    expect(root.getAttributeNames()).toEqual([]);
  });

  it('controls reflect the settings, apply changes at once and report them', () => {
    const box = document.createElement('div');
    const save = vi.fn();
    const controls = renderA11yControls(box, { ...base, mg_a11y_scale: 115 }, save);
    const radios = [...box.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => [r.value, r.checked])).toEqual([['100', false], ['115', true], ['130', false]]);
    expect(new Set(radios.map((r) => r.name)).size).toBe(1);
    expect(box.querySelector('legend')!.dataset.i18n).toBe('a11yScaleLabel');

    const contrast = box.querySelector<HTMLInputElement>('input[data-a11y="mg_a11y_contrast"]')!;
    contrast.checked = true;
    contrast.dispatchEvent(new Event('change'));
    expect(save).toHaveBeenCalledWith('mg_a11y_contrast', true);
    expect(document.documentElement.dataset.contrast).toBe('high');
    expect(document.documentElement.dataset.scale).toBe('115'); // the rest is kept

    radios[2]!.checked = true;
    radios[2]!.dispatchEvent(new Event('change'));
    expect(save).toHaveBeenLastCalledWith('mg_a11y_scale', 130);

    controls.fill(base);
    expect(contrast.checked).toBe(false);
    expect(radios[0]!.checked).toBe(true);
    applyA11y(base);
  });

  it('two sets of controls on one page do not share a radio group', () => {
    const a = document.createElement('div');
    const b = document.createElement('div');
    renderA11yControls(a, base, vi.fn());
    renderA11yControls(b, base, vi.fn());
    expect(a.querySelector<HTMLInputElement>('input[type="radio"]')!.name).not.toBe(b.querySelector<HTMLInputElement>('input[type="radio"]')!.name);
  });
});

describe('tour', () => {
  it('starts with the welcome (no target) and then points at parts of the window', () => {
    expect(TOUR_STEPS[0]!.target).toBeNull();
    expect(TOUR_STEPS.slice(1).every((s) => typeof s.target === 'string')).toBe(true);
  });

  it('placeCard: below the target, else above, always inside the window', () => {
    expect(placeCard(null, 200, 500)).toBe(150);
    expect(placeCard(null, 600, 500)).toBe(8); // taller than the window: pinned to the top
    expect(placeCard({ top: 40, bottom: 80 }, 150, 500)).toBe(90); // fits below
    expect(placeCard({ top: 400, bottom: 440 }, 150, 500)).toBe(240); // fits above
    expect(placeCard({ top: 100, bottom: 420 }, 150, 500)).toBe(8); // neither: more room above
    expect(placeCard({ top: 60, bottom: 300 }, 190, 500)).toBe(302); // neither: more room below
  });
});
