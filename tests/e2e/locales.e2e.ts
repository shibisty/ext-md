// Interface languages: the full list is offered, the chosen one is applied
// without a reload, and Arabic/Persian/Hebrew flip the window right-to-left.

import { expect, test } from './fixtures';

test('54 languages are offered; a right-to-left one mirrors the window and back', async ({ context, servers, openPopup }) => {
  const page = await context.newPage();
  await page.goto(`${servers.page}/index.html`);
  const popup = await openPopup(page);
  const root = popup.locator('html');
  await expect(root).toHaveAttribute('dir', 'ltr');

  await popup.click('#settingsBtn');
  const options = popup.locator('#langSelect option');
  await expect(options).toHaveCount(55); // "auto" + 54
  await expect(popup.locator('#langSelect option[value="he"]')).toHaveText('עברית');

  await popup.selectOption('#langSelect', 'ar');
  await expect(root).toHaveAttribute('dir', 'rtl');
  await expect(root).toHaveAttribute('lang', 'ar');
  await expect(popup.locator('[data-i18n="settingsLanguage"]').first()).toHaveText('اللغة');

  // Mirrored: the title sits at the right edge, the toolbar at the left.
  await popup.click('#settingsBtn');
  const x = async (selector: string) => (await popup.locator(selector).boundingBox())!.x;
  expect(await x('#refreshBtn')).toBeLessThan(await x('.brand-name'));
  expect(await x('.tab[data-filter="video"]')).toBeLessThan(await x('.tab[data-filter="all"]'));
  // Numbers stay left-to-right.
  await expect(popup.locator('#tableBody tr').first().locator('.col-size')).toHaveCSS('direction', 'ltr');

  // The options page follows the same setting.
  const opt = await context.newPage();
  await opt.goto(popup.url().replace(/popup\.html.*/, 'options.html'));
  await expect(opt.locator('html')).toHaveAttribute('dir', 'rtl');
  await opt.close();

  await popup.click('#settingsBtn');
  await popup.selectOption('#langSelect', 'pt_BR');
  await expect(root).toHaveAttribute('dir', 'ltr');
  await expect(root).toHaveAttribute('lang', 'pt-BR');
});
