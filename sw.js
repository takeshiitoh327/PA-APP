// Caches the app shell only. GitHub API responses (personal data) are never
// cached here: requests to other origins pass straight through.

const VERSION = "pa-app-V1.03";
const SHELL = [
  "./",
  "index.html",
  "style.css",
  "manifest.webmanifest",
  "js/app.js",
  "js/gh.js",
  "js/logfmt.js",
  "js/stats.js",
  "js/push.js",
  "js/weather.js",
  "js/repairs.js",
  "js/outbox.js",
  "js/estimates.js",
  "js/muscles.js",
  "js/projects.js",
  "js/habits.js",
  "js/plan.js",
  "icons/badge-96.png",
  "vendor/marked.min.js",
  "vendor/purify.min.js",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== PUSH_LOG_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network first so updates show up right away; the cache covers offline starts.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  event.respondWith(
    fetch(event.request, { cache: "no-cache" })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true }).then((r) => r || caches.match("index.html")))
  );
});

// Receipt log: every push that reaches this phone is noted (time, title,
// whether it was shown), so the settings page can tell "never arrived" from
// "arrived but not shown". Same format as addReceipt in js/push.js.
const PUSH_LOG_CACHE = "pa-push-log";
const PUSH_LOG_URL = "./__push-log__.json";

// A second copy lives in IndexedDB, in case something on the phone clears
// Cache Storage (seen 2026-12-29/30). Same store as js/push.js.
function diagDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("pa-diag", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
function diagTx(mode, fn) {
  return diagDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction("kv", mode);
        const req = fn(tx.objectStore("kv"));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
      })
  );
}

async function logReceiptIdb(entry) {
  try {
    const list = (await diagTx("readonly", (st) => st.get("push-log"))) || [];
    const next = [entry, ...(Array.isArray(list) ? list : [])].slice(0, 10);
    await diagTx("readwrite", (st) => st.put(next, "push-log"));
  } catch {
    // diagnostic only
  }
}

async function logReceipt(entry) {
  await logReceiptIdb(entry);
  try {
    const cache = await caches.open(PUSH_LOG_CACHE);
    const old = await cache.match(PUSH_LOG_URL);
    let list = [];
    try {
      list = old ? await old.json() : [];
    } catch {
      list = [];
    }
    const next = [entry, ...(Array.isArray(list) ? list : [])].slice(0, 10);
    await cache.put(PUSH_LOG_URL, new Response(JSON.stringify(next), { headers: { "Content-Type": "application/json" } }));
  } catch {
    // the log is only a diagnostic
  }
}

// Alerts sent by the scheduled brief and review (scripts/web_push.mjs).
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "個人助理", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "個人助理";
  const at = new Date().toISOString();
  event.waitUntil(
    self.registration
      .showNotification(title, {
        body: data.body || "",
        icon: "icons/icon-192.png",
        badge: "icons/badge-96.png",
        tag: data.tag || "pa-alert",
        renotify: true,
        data: { url: data.url || "./#/today" },
      })
      .then(
        () => logReceipt({ at, title, shown: true }),
        (e) => logReceipt({ at, title, shown: false, error: String((e && e.message) || e) })
      )
  );
});

// Open the linked page, reusing an open window of the app when there is one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "./#/today", self.registration.scope).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(self.registration.scope) && "focus" in client) {
          return client.navigate(url).then((c) => (c || client).focus());
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
