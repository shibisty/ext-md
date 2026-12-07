// i18n. The catalogue is always loaded by hand (one small JSON) instead of
// relying on chrome.i18n: the user can pick any language in Settings, and for
// "auto" our own matching covers what the browsers resolve differently
// (nb → no, es-MX → es_419, zh-HK → zh_TW…). chrome.i18n stays the fallback.

import { isRtl, resolveLocale, toLangTag } from './locales';
import type { LangSetting } from './types';

export interface CatalogEntry {
  message: string;
  placeholders?: Record<string, { content: string }>;
}
export type Catalog = Record<string, CatalogEntry>;

/** Applies Chrome-style $NAME$ placeholders ($1, $2… in `content`) and `$$` escapes. */
export function formatMessage(entry: CatalogEntry, subs: string[] = []): string {
  let text = entry.message;
  const placeholders = entry.placeholders ?? {};
  for (const name of Object.keys(placeholders)) {
    const content = placeholders[name]?.content ?? '';
    const value = content.replace(/\$(\d)/g, (_, d: string) => subs[Number(d) - 1] ?? '');
    // Function replacer: `value` may itself contain `$&`, `$1`… which a string
    // replacement would interpret.
    text = text.replace(new RegExp(`\\$${name}\\$`, 'gi'), () => value);
  }
  return text.replace(/\$\$/g, '$');
}

let catalog: Catalog | null = null;

let currentLocale = 'en';

/** The locale to show: the explicit choice, or the best match for the browser's language. */
export function catalogLangFor(setting: LangSetting, uiLanguage: string): string {
  return setting === 'auto' ? resolveLocale(uiLanguage) : setting;
}

/** Locale code of the catalogue in use (e.g. "pt_BR"). */
export function activeLocale(): string {
  return currentLocale;
}

/** lang and dir on <html>: right-to-left languages mirror the whole interface. */
export function applyDocumentLanguage(locale: string, root: HTMLElement = document.documentElement): void {
  root.lang = toLangTag(locale);
  root.dir = isRtl(locale) ? 'rtl' : 'ltr';
}

export async function loadCatalog(setting: LangSetting): Promise<void> {
  const locale = catalogLangFor(setting, chrome.i18n.getUILanguage?.() ?? 'en');
  try {
    const res = await fetch(chrome.runtime.getURL(`_locales/${locale}/messages.json`));
    catalog = (await res.json()) as Catalog;
    currentLocale = locale;
  } catch {
    // Missing file: chrome.i18n answers instead, in the browser's own language.
    catalog = null;
    currentLocale = resolveLocale(chrome.i18n.getUILanguage?.() ?? 'en');
  }
  if (typeof document !== 'undefined') applyDocumentLanguage(currentLocale);
}

export function setCatalog(c: Catalog | null): void {
  catalog = c;
}

export function t(key: string, subs?: string[]): string {
  const entry = catalog?.[key];
  if (entry) return formatMessage(entry, subs);
  return chrome.i18n.getMessage(key, subs) || key;
}

export function localizeDom(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n!);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle!);
    // Icon-only buttons: the tooltip text is also their accessible name.
    el.setAttribute('aria-label', el.title);
  });
}
