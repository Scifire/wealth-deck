import en from '/locales/en.js';
import de from '/locales/de.js';
import { setNumberLocale } from '/shared/calculations.js';

/**
 * Available UI languages. To add a language, create /locales/<code>.js with the
 * same keys as en.js and register it here. Missing keys fall back to English.
 */
export const LANGUAGES = {
  en: { label: 'English', locale: 'en-GB', messages: en },
  de: { label: 'Deutsch', locale: 'de-DE', messages: de }
};

export const DEFAULT_LANGUAGE = 'en';
const STORAGE_KEY = 'wealth_deck_language';

let currentLanguage = DEFAULT_LANGUAGE;

const lookup = (messages, key) => key.split('.').reduce((node, part) => node?.[part], messages);

/**
 * Translate a key such as "overview.title". `{name}` placeholders are replaced
 * with values from `vars` (callers must escape user-provided values for HTML).
 */
export function t(key, vars = {}) {
  let value = lookup(LANGUAGES[currentLanguage].messages, key);
  if (value == null) value = lookup(LANGUAGES[DEFAULT_LANGUAGE].messages, key);
  if (value == null) return key;
  if (typeof value !== 'string') return value;
  return value.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
}

export function getLanguage() {
  return currentLanguage;
}

export function setLanguage(lang) {
  currentLanguage = LANGUAGES[lang] ? lang : DEFAULT_LANGUAGE;
  setNumberLocale(LANGUAGES[currentLanguage].locale);
  try {
    localStorage.setItem(STORAGE_KEY, currentLanguage);
  } catch {
    // storage unavailable (private mode): the choice lasts for this page only
  }
  applyTranslations();
}

export function initLanguage() {
  let saved = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  setLanguage(saved || DEFAULT_LANGUAGE);
}

/**
 * Translate static markup: elements carry data-i18n (text content),
 * data-i18n-placeholder, data-i18n-title or data-i18n-aria-label attributes.
 */
export function applyTranslations(root = document) {
  document.documentElement.lang = currentLanguage;
  document.title = t('app.documentTitle');
  root.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-placeholder]').forEach(el => { el.placeholder = t(el.dataset.i18nPlaceholder); });
  root.querySelectorAll('[data-i18n-title]').forEach(el => { el.title = t(el.dataset.i18nTitle); });
  root.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  });
  root.querySelectorAll('select.language-select').forEach(sel => { sel.value = currentLanguage; });
}
