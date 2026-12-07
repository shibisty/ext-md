// First-run welcome (accessibility preferences, then the tour) and the
// accessibility settings themselves.

import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';

async function pendingFlag(sw: Worker): Promise<unknown> {
  return sw.evaluate(async () => (await chrome.storage.local.get('mg_onboarding_pending')).mg_onboarding_pending);
}

async function open(context: { newPage(): Promise<Page> }, origin: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${origin}/index.html`);
  return page;
}

test('a first install greets with accessibility settings, then tours the window — once', async ({ context, servers, openPopup, worker }) => {
  const sw = await worker();
  await expect.poll(() => pendingFlag(sw)).toBe(true);

  const page = await open(context, servers.page);
  let popup = await openPopup(page, 'popup.html', { welcome: true });
  const card = popup.locator('.tour-card');
  const root = popup.locator('html');

  // Step 1: the welcome card with the preferences, focus on "Continue".
  await expect(card).toHaveAttribute('role', 'dialog');
  await expect(card.locator('h2')).toHaveText('Welcome to Media Grabber');
  await expect(card.locator('.tour-counter')).toHaveText('1 of 5');
  await expect(popup.locator('#tourNext')).toBeFocused();
  await expect(popup.locator('#tourBack')).toBeHidden();

  // Preferences apply immediately and are saved.
  await card.getByText('130%').click();
  await expect(root).toHaveAttribute('data-scale', '130');
  await card.locator('input[data-a11y="mg_a11y_contrast"]').check();
  await expect(root).toHaveAttribute('data-contrast', 'high');
  await card.locator('input[data-a11y="mg_a11y_targets"]').check();
  await expect(root).toHaveAttribute('data-targets', 'large');
  await expect
    .poll(() => sw.evaluate(() => chrome.storage.local.get(['mg_a11y_scale', 'mg_a11y_contrast', 'mg_a11y_targets'])))
    .toEqual({ mg_a11y_scale: 130, mg_a11y_contrast: true, mg_a11y_targets: true });
  // The card stays fully inside the window whatever the size.
  const fits = () =>
    card.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const frame = el.parentElement!.getBoundingClientRect(); // the overlay covers the window
      return r.top >= frame.top - 1 && r.bottom <= frame.bottom + 1 && r.left >= frame.left - 1 && r.right <= frame.right + 1;
    });
  expect(await fits()).toBe(true);

  // The window behind the overlay can't be clicked.
  await popup.locator('.tour-overlay').click({ position: { x: 5, y: 5 } });
  await expect(popup.locator('#settingsView')).toBeHidden();

  // Tour: each step points at its part of the window.
  const targets = ['#tabs', '#tableArea', '#downloadBtn', '.topbar-actions'];
  await popup.click('#tourNext');
  for (const [i, selector] of targets.entries()) {
    await expect(popup.locator('.tour-target')).toHaveCount(1);
    expect(await popup.locator(selector).evaluate((el) => el.classList.contains('tour-target'))).toBe(true);
    await expect(card.locator('.tour-counter')).toHaveText(`${i + 2} of 5`);
    await expect(card.locator('.a11y-controls')).toBeHidden();
    expect(await fits()).toBe(true);
    if (i < targets.length - 1) await popup.keyboard.press('ArrowRight');
  }
  // Back with the keyboard, forward again, then Done.
  await popup.keyboard.press('ArrowLeft');
  await expect(card.locator('.tour-counter')).toHaveText('4 of 5');
  await popup.click('#tourNext');
  await expect(popup.locator('#tourNext')).toHaveText('Done');
  await expect(popup.locator('#tourSkip')).toBeHidden();
  await popup.keyboard.press('Enter');

  await expect(popup.locator('.tour-overlay')).toHaveCount(0);
  await expect(popup.locator('.tour-target')).toHaveCount(0);
  await expect.poll(() => pendingFlag(sw)).toBeUndefined();

  // Next time: no welcome, preferences still applied.
  await popup.close();
  popup = await openPopup(page, 'popup.html', { welcome: true });
  await expect(popup.locator('#tableBody tr').first()).toBeVisible();
  await expect(popup.locator('.tour-overlay')).toHaveCount(0);
  await expect(popup.locator('html')).toHaveAttribute('data-scale', '130');
  await expect(popup.locator('html')).toHaveAttribute('data-contrast', 'high');
});

test('Escape skips the welcome; Settings can show it again and hold the same preferences', async ({ context, servers, openPopup, worker }) => {
  const sw = await worker();
  await expect.poll(() => pendingFlag(sw)).toBe(true);
  const page = await open(context, servers.page);
  const popup = await openPopup(page, 'popup.html', { welcome: true });
  await expect(popup.locator('.tour-card')).toBeVisible();

  // Tab never leaves the dialog.
  for (let i = 0; i < 8; i++) {
    await popup.keyboard.press('Tab');
    expect(await popup.evaluate(() => !!document.activeElement?.closest('.tour-card'))).toBe(true);
  }
  await popup.keyboard.press('Escape');
  await expect(popup.locator('.tour-overlay')).toHaveCount(0);
  await expect.poll(() => pendingFlag(sw)).toBeUndefined();

  // Accessibility section in Settings.
  await popup.click('#settingsBtn');
  const controls = popup.locator('#a11yControls');
  await controls.locator('input[data-a11y="mg_a11y_motion"]').check();
  await expect(popup.locator('html')).toHaveAttribute('data-motion', 'reduce');
  expect(await popup.evaluate(() => getComputedStyle(document.querySelector('.icon-btn')!).transitionDuration)).toBe('0s');
  await controls.getByText('115%').click();
  await expect(popup.locator('html')).toHaveAttribute('data-scale', '115');
  await controls.getByText('100%').click();
  await expect(popup.locator('html')).not.toHaveAttribute('data-scale', /.+/);

  await popup.click('#tourBtn');
  await expect(popup.locator('.tour-card h2')).toHaveText('Welcome to Media Grabber');
  await expect(popup.locator('#mainView')).toBeVisible();
  // The welcome step shows what was chosen in Settings.
  await expect(popup.locator('.tour-card input[data-a11y="mg_a11y_motion"]')).toBeChecked();
  await popup.click('#tourSkip');
  await expect(popup.locator('.tour-overlay')).toHaveCount(0);
});

test('accessibility basics: names for icon buttons, live status, keyboard sorting; options page has the settings', async ({ context, servers, openPopup, extensionId }) => {
  const page = await open(context, servers.page);
  const popup = await openPopup(page);
  await expect(popup.locator('#tableBody tr').first()).toBeVisible();

  for (const id of ['#sidePanelBtn', '#themeBtn', '#settingsBtn', '#refreshBtn']) {
    await expect(popup.locator(id)).toHaveAttribute('aria-label', /.+/);
  }
  await expect(popup.locator('#statusLine')).toHaveAttribute('aria-live', 'polite');
  await expect(popup.locator('#tableBody tr input[type="checkbox"]').first()).toHaveAttribute('aria-label', /.+/);

  const sizeHeader = popup.locator('th[data-sort="size"]');
  await expect(sizeHeader).toHaveAttribute('aria-sort', 'none');
  await sizeHeader.focus();
  await popup.keyboard.press('Enter');
  await expect(sizeHeader).toHaveAttribute('aria-sort', 'ascending');
  await popup.keyboard.press(' ');
  await expect(sizeHeader).toHaveAttribute('aria-sort', 'descending');

  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.locator('#a11yControls input[data-a11y="mg_a11y_contrast"]').check();
  await expect(options.locator('html')).toHaveAttribute('data-contrast', 'high');
  await expect(options.locator('#tourBtn')).toHaveCount(0);
});
