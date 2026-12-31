/** Hide Live nav on static hosts (no AIS API). */
import { isStaticHost } from './api.js';

document.querySelectorAll('a[data-nav-live]').forEach((a) => {
  if (isStaticHost()) a.hidden = true;
});

/* Offline support on every page (the worker never touches /api/). */
const IS_LOCAL_TEST = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && !/[?&]sw=1/.test(location.search);
if ('serviceWorker' in navigator && IS_LOCAL_TEST) {
  // Local testing (_serve.bat): no offline worker, so edits show on reload. Add ?sw=1 to test offline.
  navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister())).catch(() => {});
  if (window.caches) caches.keys().then((keys) => keys.forEach((k) => caches.delete(k))).catch(() => {});
} else if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

/* Publish (commit + push) — only when the site is served from this computer. */
if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
  import('./publish.js?v=nofetch1').then((m) => m.initPublish()).catch(() => {});
}

/* Top bar: Rhodes apps rose, then the site logo + short name (home), then the page links, About right. */
const navEl = document.querySelector('.app-nav');
if (navEl && !navEl.querySelector('.nav-logo')) {
  const home = '<a href="./ferries.html" class="nav-logo-link" aria-label="Rhodes Port home"><img class="nav-logo" src="./icons/icon-32.png" width="26" height="26" alt="" /><span class="nav-site-name">Rhodes Port</span></a>';
  const apps = navEl.querySelector('#fh-apps');
  if (apps) apps.insertAdjacentHTML('afterend', home);
  else navEl.insertAdjacentHTML('afterbegin', home);
}

/* Pinch zoom + text selection (Settings in About; shared by the Rhodes apps). */
if (window.RK && window.RK.applyViewPrefs) window.RK.applyViewPrefs({ zoom: true, select: true });

/* Rhodes apps switcher (Bus · Ferries · Guide). */
if (window.RK) window.RK.switcher(document.getElementById('fh-apps'), 'ferries');
