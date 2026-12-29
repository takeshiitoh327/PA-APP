// Web Push subscription for the morning brief and evening review alerts.
// The subscription is saved in the private repo, where the scheduled runs
// read it (scripts/web_push.mjs in personal-assistant). The private VAPID key
// lives only in the cloud environment.

export const VAPID_PUBLIC_KEY =
  "BL5kMgWm6VEtc0PPvLb6faE93pdj2rnx-BCHkm7ZgmBIK6IYchUEFMvczC85lYeDvgrhCGby4ytAtDytCcjd_TQ";
export const PUSH_PATH = "config/push-subscriptions.json";
const PATH = PUSH_PATH;

export function pushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function keyBytes(b64) {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

function deviceName() {
  const ua = navigator.userAgent;
  const model = /Android [\d.]+; ([^;)]+)/.exec(ua);
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : "Browser";
  return model && model[1] !== "K" ? `${os} ${model[1]}` : os;
}

// A subscription made with an older VAPID key can no longer receive pushes.
function usesCurrentKey(sub) {
  const key = sub.options && sub.options.applicationServerKey;
  if (!key) return true;
  const a = new Uint8Array(key);
  const b = keyBytes(VAPID_PUBLIC_KEY);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

// True when the list in the repo holds this endpoint. The scheduled runs
// remove a subscription that the push service reports as expired (404/410),
// while the phone may still hold it.
export function listed(text, endpoint) {
  try {
    return (text ? JSON.parse(text) : []).some((s) => s.endpoint === endpoint);
  } catch {
    return true;
  }
}

// What the today page should say about App notifications: "ok" (nothing),
// "dropped" (the repo no longer lists this phone's subscription), "denied"
// (permission blocked), "stale" (old key) or "off" (no subscription).
// text is the repo's subscription list; undefined when it could not be read.
export function nudgeKind({ sub, stale, permission, text }) {
  if (sub) return text !== undefined && !listed(text, sub.endpoint) ? "dropped" : "ok";
  if (permission === "denied") return "denied";
  return stale ? "stale" : "off";
}

// Receipt log kept by sw.js: newest first, at most 10.
export const PUSH_LOG_CACHE = "pa-push-log";
const PUSH_LOG_URL = "./__push-log__.json";

// "2026-12-26T12:35:10Z" -> "12/26 20:35" (Asia/Taipei)
export function taipeiStamp(iso) {
  const d = new Date(new Date(iso).getTime() + 8 * 3600 * 1000);
  if (isNaN(d)) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

// IndexedDB "pa-diag" / store "kv": keys "push-log" (copy kept by sw.js)
// and "mark" (storage marker). Same helpers as sw.js.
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

async function cacheReceipts() {
  if (!("caches" in self)) return [];
  const cache = await caches.open(PUSH_LOG_CACHE);
  const res = await cache.match(PUSH_LOG_URL);
  if (!res) return [];
  const list = await res.json().catch(() => []);
  return Array.isArray(list) ? list : [];
}

// Both copies merged (one may have been cleared), newest first, at most 10.
export function mergeReceipts(a, b) {
  const seen = new Set();
  return [...a, ...b]
    .filter((r) => r && r.at && !seen.has(r.at + "|" + r.title) && seen.add(r.at + "|" + r.title))
    .sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0))
    .slice(0, 10);
}

export async function readReceipts() {
  const [a, b] = await Promise.all([
    cacheReceipts().catch(() => []),
    diagTx("readonly", (st) => st.get("push-log")).catch(() => []),
  ]);
  return mergeReceipts(a, Array.isArray(b) ? b : []);
}

// Storage markers: the first time each store is seen empty, it gets the
// current time. A newer time on one store than the others means that store
// was cleared then. Returns { cache, idb, local }: { at, fresh } or null.
const MARK_URL = "./__mark__.json";
export async function storageMarks(now = new Date().toISOString()) {
  const one = async (read, write) => {
    try {
      const at = await read();
      if (at) return { at, fresh: false };
      await write(now);
      return { at: now, fresh: true };
    } catch {
      return null;
    }
  };
  const cache = () => caches.open(PUSH_LOG_CACHE);
  return {
    cache: await one(
      async () => {
        const r = await (await cache()).match(MARK_URL);
        return r ? (await r.json()).at : null;
      },
      async (at) => (await cache()).put(MARK_URL, new Response(JSON.stringify({ at })))
    ),
    idb: await one(
      () => diagTx("readonly", (st) => st.get("mark")),
      (at) => diagTx("readwrite", (st) => st.put(at, "mark"))
    ),
    local: await one(
      async () => localStorage.getItem("pa-mark"),
      async (at) => localStorage.setItem("pa-mark", at)
    ),
  };
}

// Returns { sub, stale }: stale is true when the phone holds a subscription
// for an old key and needs to subscribe again.
export async function currentSubscription() {
  if (!pushSupported()) return { sub: null, stale: false };
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub && !usesCurrentKey(sub)) return { sub: null, stale: true };
  return { sub, stale: false };
}

function upsert(text, sub) {
  const list = text ? JSON.parse(text) : [];
  const json = sub.toJSON();
  const entry = { device: deviceName(), added: new Date().toISOString().slice(0, 10), endpoint: json.endpoint, keys: json.keys };
  const next = list.filter((s) => s.endpoint !== json.endpoint).concat(entry);
  return JSON.stringify(next, null, 2) + "\n";
}

function remove(text, endpoint) {
  const list = text ? JSON.parse(text) : [];
  return JSON.stringify(list.filter((s) => s.endpoint !== endpoint), null, 2) + "\n";
}

// fresh: drop the phone's current subscription first and get a new one
// (used when the push service already reported the old one as expired).
export async function enablePush(repo, { fresh = false } = {}) {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("通知權限被拒絕。請到手機設定 → 應用程式 → Chrome（或助理）→ 通知，允許後再試");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  let oldEndpoint = null;
  if (sub && (fresh || !usesCurrentKey(sub))) {
    oldEndpoint = sub.endpoint;
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
  await repo.updateFile(PATH, (text) => upsert(oldEndpoint ? remove(text, oldEndpoint) : text, sub), "Add push subscription");
  return sub;
}

export async function disablePush(repo) {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  await repo.updateFile(PATH, (text) => remove(text, endpoint), "Remove push subscription");
}

export async function showLocalTest() {
  const reg = await navigator.serviceWorker.ready;
  await reg.showNotification("🔔 測試通知", {
    body: "這是手機本機的測試，代表通知權限正常",
    icon: "icons/icon-192.png",
    badge: "icons/badge-96.png",
    tag: "pa-local-test",
    data: { url: "./#/today" },
  });
}
