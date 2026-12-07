import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyDocumentLanguage, catalogLangFor, formatMessage, setCatalog, t, type Catalog } from '../../src/shared/i18n';
import { LOCALES, isLocaleCode, isRtl, resolveLocale } from '../../src/shared/locales';

const root = resolve(__dirname, '../..');
const load = (lang: string) => JSON.parse(readFileSync(resolve(root, `public/_locales/${lang}/messages.json`), 'utf8')) as Catalog;
const locales = { en: load('en'), ru: load('ru'), uk: load('uk') };

describe('formatMessage', () => {
  it('substitutes named placeholders', () => {
    const entry = locales.en.selectedLabel!;
    expect(formatMessage(entry, ['3', '10'])).toBe('Selected: 3 of 10');
  });
  it('does not interpret $& and friends inside substituted values', () => {
    const entry = { message: 'Error: $MSG$', placeholders: { msg: { content: '$1' } } };
    expect(formatMessage(entry, ['cost $& and $1'])).toBe('Error: cost $& and $1');
  });
  it('turns $$ into $', () => {
    expect(formatMessage({ message: 'Price $$5' })).toBe('Price $5');
  });
});

describe('choosing the locale', () => {
  it('an explicit choice wins; "auto" follows the browser language', () => {
    expect(catalogLangFor('uk', 'de-DE')).toBe('uk');
    expect(catalogLangFor('auto', 'ru')).toBe('ru');
    expect(catalogLangFor('auto', 'uk-UA')).toBe('uk');
    expect(catalogLangFor('auto', 'de-DE')).toBe('de');
  });

  it.each([
    ['de', 'de'],
    ['de-AT', 'de'],
    ['pt-BR', 'pt_BR'],
    ['pt-PT', 'pt_PT'],
    ['pt', 'pt_BR'],
    ['pt-AO', 'pt_PT'],
    ['es', 'es'],
    ['es-ES', 'es'],
    ['es-419', 'es_419'],
    ['es-MX', 'es_419'],
    ['en', 'en'],
    ['en-US', 'en_US'],
    ['en-GB', 'en_GB'],
    ['en-AU', 'en_GB'],
    ['en-CA', 'en'],
    ['zh-CN', 'zh_CN'],
    ['zh-TW', 'zh_TW'],
    ['zh-HK', 'zh_TW'],
    ['zh-Hant', 'zh_TW'],
    ['zh-Hans-HK', 'zh_CN'],
    ['zh', 'zh_CN'],
    ['nb', 'no'],
    ['nb-NO', 'no'],
    ['nn', 'no'],
    ['iw', 'he'],
    ['tl', 'fil'],
    ['fil-PH', 'fil'],
    ['sr-Latn-RS', 'sr'],
    ['xx', 'en'],
    ['', 'en'],
  ])('browser language %s → %s', (ui, expected) => {
    expect(resolveLocale(ui)).toBe(expected);
  });

  it('marks right-to-left languages and sets lang/dir on the document', () => {
    expect(LOCALES.filter((l) => l.rtl).map((l) => l.code)).toEqual(['ar', 'fa', 'he']);
    const root = document.createElement('html');
    applyDocumentLanguage('ar', root);
    expect([root.lang, root.dir]).toEqual(['ar', 'rtl']);
    applyDocumentLanguage('pt_BR', root);
    expect([root.lang, root.dir]).toEqual(['pt-BR', 'ltr']);
    expect(isRtl('he')).toBe(true);
    expect(isLocaleCode('zh_TW')).toBe(true);
    expect(isLocaleCode('xx')).toBe(false);
  });
});

describe('t()', () => {
  it('uses the explicit catalog when set, else chrome.i18n', () => {
    setCatalog(locales.uk);
    expect(t('tabAll')).toBe(locales.uk.tabAll!.message);
    setCatalog(null);
    expect(t('tabAll')).toBe('msg:tabAll');
  });
});

describe('locales', () => {
  const enKeys = Object.keys(locales.en).sort();
  const shipped = readdirSync(resolve(root, 'public/_locales')).sort();

  it('the locale table and the _locales folders list the same languages', () => {
    expect(shipped).toEqual(LOCALES.map((l) => l.code).sort());
  });

  // Manifest limits for the store listing.
  const tokens = (text: string) => (text.match(/\$[A-Za-z0-9_@]+\$/g) ?? []).map((x) => x.toUpperCase()).sort();

  it.each(shipped)('%s: same keys, placeholders and $TOKENS$ as en; name ≤ 75, description ≤ 132', (code) => {
    const catalog = load(code);
    expect(Object.keys(catalog).sort()).toEqual(enKeys);
    for (const key of enKeys) {
      const entry = catalog[key]!;
      expect(entry.message.trim(), `${code}:${key}`).not.toBe('');
      expect(entry.placeholders ?? null, `${code}:${key}`).toEqual(locales.en[key]!.placeholders ?? null);
      expect(tokens(entry.message), `${code}:${key}`).toEqual(tokens(locales.en[key]!.message));
    }
    expect([...catalog.appName!.message].length).toBeLessThanOrEqual(75);
    expect([...catalog.appDesc!.message].length).toBeLessThanOrEqual(132);
    expect(catalog.appName!.message.startsWith('Media Grabber')).toBe(true);
  });

  it('every data-i18n key used in the HTML exists', () => {
    for (const file of ['popup.html', 'sidepanel.html', 'options.html']) {
      const html = readFileSync(resolve(root, 'src/ui', file), 'utf8');
      for (const m of html.matchAll(/data-i18n(?:-title)?="([^"]+)"/g)) {
        expect(locales.en, `${file}: ${m[1]}`).toHaveProperty(m[1]!);
      }
    }
  });

  it('every t("…") key used in the code exists', () => {
    const files = ['src/ui/popup/main.ts', 'src/ui/popup/table.ts', 'src/ui/popup/lightbox.ts', 'src/ui/settings-form.ts', 'src/ui/options/main.ts'];
    for (const file of files) {
      const code = readFileSync(resolve(root, file), 'utf8');
      for (const m of code.matchAll(/\bt\('([A-Za-z]+)'/g)) expect(locales.en, `${file}: ${m[1]}`).toHaveProperty(m[1]!);
    }
    const state = readFileSync(resolve(root, 'src/ui/popup/state.ts'), 'utf8');
    for (const m of state.matchAll(/key: '([A-Za-z]+)'/g)) expect(locales.en).toHaveProperty(m[1]!);
  });
});
