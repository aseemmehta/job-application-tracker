/* Google Analytics 4, loaded only after the visitor clicks Allow.
 *
 * - No GA code or network request runs before consent.
 * - Tracks page views and a `save_application` event on every Save click.
 * - No user ID, no email, no job links, and no job descriptions are sent.
 * - Google signals and ad personalization are off.
 */
import { GA_ID } from '../config.js';

const KEY = 'at-consent-ga'; // 'granted' | 'denied' | absent = not asked yet
const SRC = 'https://www.googletagmanager.com/gtag/js';

const listeners = new Set();
let loaded = false;

const read = () => {
  try { return localStorage.getItem(KEY); } catch { return null; }
};
const write = v => {
  try { localStorage.setItem(KEY, v); } catch { /* ignore */ }
};

export const analyticsConfigured = /^G-[A-Z0-9]{4,}$/.test(GA_ID);

export const getConsent = () => {
  if (!analyticsConfigured) return null;
  const v = read();
  return v === 'granted' || v === 'denied' ? v : null;
};

export const subscribe = fn => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const notify = () => listeners.forEach(fn => fn());

const cleanBaseUrl = () => location.origin + location.pathname;

function load() {
  if (loaded || !analyticsConfigured) return;
  loaded = true;
  window['ga-disable-' + GA_ID] = false;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() { window.dataLayer.push(arguments); };
  window.gtag('js', new Date());
  window.gtag('consent', 'default', {
    analytics_storage: 'granted',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  });
  window.gtag('config', GA_ID, {
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    page_location: cleanBaseUrl(),
    page_title: 'Application Tracker',
    page_referrer: '',
  });
  const s = document.createElement('script');
  s.async = true;
  s.src = SRC + '?id=' + encodeURIComponent(GA_ID);
  document.head.appendChild(s);
}

function clearCookies() {
  const host = location.hostname;
  document.cookie.split(';').forEach(c => {
    const name = c.split('=')[0].trim();
    if (name === '_ga' || name.startsWith('_ga_') || name === '_gid') {
      [host, '.' + host, ''].forEach(d => {
        document.cookie = name + '=; Max-Age=0; path=/' + (d ? '; domain=' + d : '');
      });
    }
  });
}

export function accept() {
  if (!analyticsConfigured) return;
  write('granted');
  if (loaded && window.gtag) {
    window['ga-disable-' + GA_ID] = false;
    window.gtag('consent', 'update', { analytics_storage: 'granted' });
  } else {
    load();
  }
  notify();
}

export function decline() {
  write('denied');
  if (analyticsConfigured) {
    window['ga-disable-' + GA_ID] = true;
    if (loaded && window.gtag) {
      window.gtag('consent', 'update', { analytics_storage: 'denied' });
    }
    clearCookies();
  }
  notify();
}

export function initAnalytics() {
  if (getConsent() === 'granted') load();
}

/** Record a tab or view change when GA4 consent is granted. */
export function trackPageView(viewName) {
  if (!analyticsConfigured || getConsent() !== 'granted' || !window.gtag) return;
  const safeView = String(viewName || 'applied').toLowerCase().replace(/[^a-z0-9_-]/g, '');
  window.gtag('event', 'page_view', {
    page_location: `${cleanBaseUrl()}#/${safeView}`,
    page_title: `Application Tracker - ${safeView}`,
  });
}

/** Record every Save application click (create or edit) without sending links or descriptions. */
export function trackSaveApplication({ companyName, isNewCompany = false, action = 'create', hasDescription = false } = {}) {
  if (!analyticsConfigured || getConsent() !== 'granted' || !window.gtag) return;
  const cleanCompany = String(companyName || '').trim().replace(/\s+/g, ' ').slice(0, 100);
  if (!cleanCompany) return;
  window.gtag('event', 'save_application', {
    company_name: cleanCompany,
    is_new_company: Boolean(isNewCompany),
    save_action: action === 'update' ? 'update' : 'create',
    has_description: Boolean(hasDescription),
  });
}
