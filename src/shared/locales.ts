// The languages the extension ships (public/_locales/<code>) — the full set
// the Chrome Web Store accepts — with the name each language calls itself.

export interface LocaleInfo {
  /** Folder name in _locales. */
  code: string;
  /** The language's own name, shown in the language list. */
  name: string;
  /** Written right to left: the whole interface is mirrored. */
  rtl?: boolean;
}

export const LOCALES: readonly LocaleInfo[] = [
  { code: 'am', name: 'አማርኛ' },
  { code: 'ar', name: 'العربية', rtl: true },
  { code: 'bg', name: 'Български' },
  { code: 'bn', name: 'বাংলা' },
  { code: 'ca', name: 'Català' },
  { code: 'cs', name: 'Čeština' },
  { code: 'da', name: 'Dansk' },
  { code: 'de', name: 'Deutsch' },
  { code: 'el', name: 'Ελληνικά' },
  { code: 'en', name: 'English' },
  { code: 'en_GB', name: 'English (UK)' },
  { code: 'en_US', name: 'English (US)' },
  { code: 'es', name: 'Español' },
  { code: 'es_419', name: 'Español (Latinoamérica)' },
  { code: 'et', name: 'Eesti' },
  { code: 'fa', name: 'فارسی', rtl: true },
  { code: 'fi', name: 'Suomi' },
  { code: 'fil', name: 'Filipino' },
  { code: 'fr', name: 'Français' },
  { code: 'gu', name: 'ગુજરાતી' },
  { code: 'he', name: 'עברית', rtl: true },
  { code: 'hi', name: 'हिन्दी' },
  { code: 'hr', name: 'Hrvatski' },
  { code: 'hu', name: 'Magyar' },
  { code: 'id', name: 'Indonesia' },
  { code: 'it', name: 'Italiano' },
  { code: 'ja', name: '日本語' },
  { code: 'kn', name: 'ಕನ್ನಡ' },
  { code: 'ko', name: '한국어' },
  { code: 'lt', name: 'Lietuvių' },
  { code: 'lv', name: 'Latviešu' },
  { code: 'ml', name: 'മലയാളം' },
  { code: 'mr', name: 'मराठी' },
  { code: 'ms', name: 'Melayu' },
  { code: 'nl', name: 'Nederlands' },
  { code: 'no', name: 'Norsk' },
  { code: 'pl', name: 'Polski' },
  { code: 'pt_BR', name: 'Português (Brasil)' },
  { code: 'pt_PT', name: 'Português (Portugal)' },
  { code: 'ro', name: 'Română' },
  { code: 'ru', name: 'Русский' },
  { code: 'sk', name: 'Slovenčina' },
  { code: 'sl', name: 'Slovenščina' },
  { code: 'sr', name: 'Српски' },
  { code: 'sv', name: 'Svenska' },
  { code: 'sw', name: 'Kiswahili' },
  { code: 'ta', name: 'தமிழ்' },
  { code: 'te', name: 'తెలుగు' },
  { code: 'th', name: 'ไทย' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'uk', name: 'Українська' },
  { code: 'vi', name: 'Tiếng Việt' },
  { code: 'zh_CN', name: '简体中文' },
  { code: 'zh_TW', name: '繁體中文' },
];

const CODES = new Set(LOCALES.map((l) => l.code));

export function isLocaleCode(code: unknown): code is string {
  return typeof code === 'string' && CODES.has(code);
}

export function isRtl(code: string): boolean {
  return LOCALES.some((l) => l.code === code && l.rtl === true);
}

/** BCP 47 form for the lang attribute: pt_BR → pt-BR. */
export function toLangTag(code: string): string {
  return code.replace('_', '-');
}

/** Language codes browsers still report under an old or different name. */
const ALIASES: Record<string, string> = { nb: 'no', nn: 'no', iw: 'he', tl: 'fil', in: 'id' };
const BRITISH = new Set(['GB', 'AU', 'NZ', 'IE', 'ZA', 'IN']);
const TRADITIONAL = new Set(['TW', 'HK', 'MO']);

/**
 * The shipped locale that best fits a browser UI language ("de", "pt-PT",
 * "es-MX", "zh-Hant-HK", "nb-NO"…). Falls back to English.
 */
export function resolveLocale(uiLanguage: string): string {
  const parts = uiLanguage.replace(/-/g, '_').split('_').filter(Boolean);
  const lang = ALIASES[(parts[0] ?? '').toLowerCase()] ?? (parts[0] ?? '').toLowerCase();
  const script = parts.find((p, i) => i > 0 && p.length === 4)?.toLowerCase();
  const region = parts.find((p, i) => i > 0 && p.length !== 4)?.toUpperCase();

  if (region && CODES.has(`${lang}_${region}`)) return `${lang}_${region}`;
  if (lang === 'zh') return script === 'hant' || (script !== 'hans' && region !== undefined && TRADITIONAL.has(region)) ? 'zh_TW' : 'zh_CN';
  if (lang === 'pt') return region && region !== 'BR' ? 'pt_PT' : 'pt_BR';
  if (lang === 'es') return region && region !== 'ES' ? 'es_419' : 'es';
  if (lang === 'en') return region && BRITISH.has(region) ? 'en_GB' : 'en';
  return CODES.has(lang) ? lang : 'en';
}
