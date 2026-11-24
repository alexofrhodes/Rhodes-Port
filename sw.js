/* Service worker: offline app shell + bounded data cache. Never intercepts /api/ (slow AIS). */
const SHELL_CACHE = "rpa-shell-7469ba53";
const DATA_CACHE = "rpa-data-v1";
const DATA_MAX = 80; // newest day/month files kept for offline use

const SHELL = [
  "./",
  "./index.html",
  "./ferries.html",
  "./ports.html",
  "./live.html",
  "./manifest.webmanifest",
  "./css/styles.css",
  "./css/ferries.css",
  "./css/ports.css",
  "./js/about.js",
  "./js/api.js",
  "./js/config.js",
  "./js/ferries.js",
  "./js/main.js",
  "./js/nav.js",
  "./js/ports.js",
  "./js/data/ships.js",
  "./js/ui/detail.js",
  "./js/ui/map.js",
  "./js/ui/table.js",
  "./vendor/rhodes-kit/rk.css",
  "./vendor/rhodes-kit/rk.js",
  "./vendor/leaflet/leaflet.css",
  "./vendor/leaflet/leaflet.js",
  "./icons/icon.svg",
  "./icons/icon.ico",
  "./icons/icon-16.png",
  "./icons/icon-32.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE && k !== DATA_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function trimData(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - DATA_MAX; i++) await cache.delete(keys[i]);
}

/** Data: network first (fresh timetables), cached copy when offline. */
async function dataFirst(request) {
  const cache = await caches.open(DATA_CACHE);
  try {
    const res = await fetch(request, { cache: "no-store" });
    if (res && res.ok) {
      await cache.delete(request, { ignoreSearch: true });
      await cache.put(request, res.clone());
      trimData(cache);
    }
    return res;
  } catch (err) {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}

/** Shell: answer from cache at once, refresh it in the background. */
async function shellFirst(event) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(event.request, { ignoreSearch: true });
  const update = fetch(event.request)
    .then((res) => {
      if (res && res.ok) cache.put(event.request, res.clone());
      return res;
    })
    .catch(() => null);
  if (hit) {
    event.waitUntil(update);
    return hit;
  }
  const res = await update;
  if (res) return res;
  if (event.request.mode === "navigate") {
    const page = await cache.match("./ferries.html");
    if (page) return page;
  }
  return Response.error();
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes("/api/")) return;
  if (url.pathname.includes("/data/")) {
    event.respondWith(dataFirst(event.request));
    return;
  }
  event.respondWith(shellFirst(event));
});
