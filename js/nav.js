/** Hide Live nav on static hosts (no AIS API). */
import { isStaticHost } from './api.js';

document.querySelectorAll('a[data-nav-live]').forEach((a) => {
  if (isStaticHost()) a.hidden = true;
});

/* Offline support on every page (the worker never touches /api/). */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

/* Rhodes apps switcher (Bus · Ferries · Guide). */
if (window.RK) window.RK.switcher(document.getElementById('fh-apps'), 'ferries');
