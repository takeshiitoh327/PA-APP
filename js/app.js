import { Repo, loadSettings, saveSettings, clearSettings } from "./gh.js";
import {
  CATEGORIES,
  CATEGORY_LABEL,
  EXERCISES,
  EXERCISE_PRESETS,
  PHASES,
  CREW_PHASES,
  PHASE_GROUPS,
  PHASE_GROUP,
  crewOf,
  withCrew,
  parseMonth,
  monthPath,
  buildEntryLine,
  normalizeTag,
  addEntry,
  replaceEntry,
  setMood,
  setWeather,
  formatDuration,
} from "./logfmt.js";
import * as outbox from "./outbox.js";
import { STATUS_PATH, parseClosed } from "./projects.js";
import { ESTIMATE_PATH, ESTIMATE_FIELDS, parseEstimates, estimateTotal, sumInputs, inputLine } from "./estimates.js";
import { MUSCLES, FRONT, BACK } from "./muscles.js";
import { HABITS_PATH, parseHabits, habitWeek, PERIODS, periodRange, shiftPeriod, periodLabel, exerciseStats, practiceStats, weekStart, sessionTarget } from "./habits.js";
import { PLAN_PATH, PLAN_TYPES, PLAN_LABEL, PLAN_MATCH, parsePlan } from "./plan.js";
import { FIELDS as REPAIR_FIELDS, parseRepairs, repairPath, addRepair } from "./repairs.js";
import { probeHosts, todayWeather, savedWeather, isEvening, weatherLine, describe, locationPermission, diagnose, requestPositionNow, CITIES, placeSetting, savePlaceSetting, cwaKey, saveCwaKey } from "./weather.js";

// Version shown to the user, V0.NN (V0.33 was v33).
const APP_VERSION = "V1.03";
import { summarize, projectSummary, resolveRange, previousRange, openCommitments, addDays, daysBetween, sleepNights, sleepSummary, exerciseDays } from "./stats.js";
import { pushSupported, currentSubscription, enablePush, disablePush, showLocalTest, listed, nudgeKind, readReceipts, storageMarks, taipeiStamp, PUSH_PATH } from "./push.js";

const TZ = "Asia/Taipei";
const view = document.getElementById("view");
const titleEl = document.getElementById("title");
let settings = loadSettings();
let repo = new Repo(settings);

// Months are fetched lazily and kept for the session; ↻ clears them.
const cache = { months: new Map(), monthList: null, files: new Map() };

// Fixed category -> color slot, so a category keeps its color in every chart.
const SERIES = ["work", "meeting", "exercise", "health", "life", "family", "social", "finance"];
const seriesVar = (c) => (SERIES.includes(c) ? `var(--series-${SERIES.indexOf(c) + 1})` : "var(--series-other)");

// ---------- helpers ----------

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function todayTaipei() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
}

function nowTaipei(step = 5) {
  const t = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  const [h, m] = t.split(":").map(Number);
  const rounded = Math.floor(m / step) * step;
  return `${String(h % 24).padStart(2, "0")}:${String(rounded).padStart(2, "0")}`;
}

const ZH_WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"];
function zhDate(date, withYear = true) {
  const [y, m, d] = date.split("-").map(Number);
  const w = ZH_WEEKDAY[new Date(`${date}T00:00:00Z`).getUTCDay()];
  return `${withYear ? `${y} 年 ` : ""}${m} 月 ${d} 日（${w}）`;
}

const fmtH = (h) => (h >= 10 ? h.toFixed(0) : (Math.round(h * 10) / 10).toString()) + "h";

function endTime(start, hours) {
  if (!hours) return null;
  const [h, m] = start.split(":").map(Number);
  const total = h * 60 + m + Math.round(hours * 60);
  return `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function renderMarkdown(md) {
  const body = md.replace(/^# .*\n+/, "");
  return window.DOMPurify.sanitize(window.marked.parse(body));
}

let toastTimer;
let queuedNotice = false;
function toast(msg, isError = false) {
  if (queuedNotice && !isError) msg = "📴 沒有網路：已先存在手機（⏳），恢復連線後自動上傳";
  queuedNotice = false;
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.className = isError ? "show error" : "show";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ""), isError ? 6000 : 2500);
}

function errorText(e) {
  if (e.status === 401) return "Token 無效或已過期，請到設定更新";
  if (e.status === 403) return "Token 權限不足（需要 Contents 讀寫）或已達 API 上限";
  if (e.offline || e instanceof TypeError) return "沒有網路連線，請稍後再試";
  if (e.status === 409 || e.status === 422) return "GitHub 還在更新剛剛的資料，請等幾秒再按一次儲存";
  return e.message || String(e);
}

function loading(msg = "讀取中…") {
  view.innerHTML = `<div class="loading"><span class="spinner"></span>${esc(msg)}</div>`;
}

// ---------- data ----------

// Briefs and reviews appear during the day, so a file that was missing is
// looked up again next time instead of being remembered as missing.
async function getText(path) {
  if (!cache.files.has(path)) cache.files.set(path, remoteText(path));
  const text = await cache.files.get(path);
  if (text === null) cache.files.delete(path);
  return text;
}

// Projects marked closed in projects/status.md (none if the file is missing
// or cannot be read: hiding nothing is the safe default).
async function closedProjects() {
  return parseClosed(outbox.overlay(STATUS_PATH, await getText(STATUS_PATH).catch(() => null)));
}

// Set when a request fails for lack of network, so the next minute of
// reads use the phone's copies at once instead of waiting for a timeout.
let offlineUntil = 0;
const seemsOffline = () => navigator.onLine === false || Date.now() < offlineUntil;
function noteOffline(e) {
  if (e && e.offline) offlineUntil = Date.now() + 60000;
}

// A file from GitHub; offline, the last copy read on this phone.
async function remoteText(path) {
  if (seemsOffline()) {
    const copy = outbox.loadCopy(path);
    if (copy !== undefined) return copy;
  }
  try {
    const f = await repo.getFile(path);
    const text = f ? f.text : null;
    outbox.saveCopy(path, text);
    return text;
  } catch (e) {
    noteOffline(e);
    const copy = outbox.loadCopy(path);
    if (e.offline && copy !== undefined) return copy;
    if (e.offline && outbox.waitingPaths(path).length) return null;
    throw e;
  }
}

async function remoteList(dir) {
  const key = `${dir}/`;
  if (seemsOffline() && outbox.loadCopy(key)) return outbox.loadCopy(key);
  try {
    const names = (await repo.listDir(dir)).map((f) => f.name);
    outbox.saveCopy(key, names);
    return names;
  } catch (e) {
    noteOffline(e);
    if (e.offline) return outbox.loadCopy(key) || [];
    throw e;
  }
}

async function getMonth(month) {
  if (!cache.months.has(month)) {
    const path = `logs/${month}.md`;
    cache.months.set(
      month,
      remoteText(path).then((remote) => {
        const text = outbox.overlay(path, remote);
        const days = parseMonth(text || "");
        const waiting = outbox.waitingLines();
        for (const day of days.values()) for (const e of day.entries) e.waiting = waiting.has(e.line);
        return { text, days };
      })
    );
  }
  return cache.months.get(month);
}

async function allLogs() {
  if (!cache.monthList) {
    cache.monthList = remoteList("logs").then((names) =>
      [...new Set([...names, ...outbox.waitingPaths("logs/").map((p) => p.slice(5))])]
        .filter((n) => /^\d{4}-\d{2}\.md$/.test(n))
        .map((n) => n.slice(0, 7))
        .sort()
    );
  }
  const months = await cache.monthList;
  const parsed = await Promise.all(months.map(getMonth));
  const days = new Map();
  const entries = [];
  for (const p of parsed) {
    for (const [d, day] of p.days) {
      days.set(d, day);
      entries.push(...day.entries);
    }
  }
  return { days, entries };
}

// ---------- saving, with an offline outbox ----------

function forget(op) {
  if (op.kind === "repair") cache.repairs = null;
  else if (op.kind === "estimate") cache.files.delete(ESTIMATE_PATH);
  else if (op.kind === "status") cache.files.delete(STATUS_PATH);
  else if (op.kind === "plan") cache.files.delete(PLAN_PATH);
  else {
    cache.months.delete(op.date.slice(0, 7));
    cache.monthList = null;
  }
}

function runOp(op) {
  return repo.updateFile(outbox.pathOf(op), outbox.transformOf(op), outbox.messageOf(op));
}

// Saves a change to GitHub. Without network it waits in the outbox, and
// while older changes are waiting, new ones queue behind them.
async function save(op) {
  if (outbox.count() === 0 && !seemsOffline()) {
    try {
      await runOp(op);
      forget(op);
      return "saved";
    } catch (e) {
      noteOffline(e);
      if (!e.offline) throw e;
    }
  }
  outbox.add(op);
  forget(op);
  queuedNotice = op.a !== "weather";
  updateOutboxButton();
  if (!seemsOffline()) flushOutbox();
  return "queued";
}

function writeLog(date, change) {
  return save({ kind: "log", date, ...change });
}

let flushing = null;
// Uploads waiting changes in order; stops at the first network failure.
function flushOutbox() {
  if (flushing || !outbox.count() || !settings.token) return flushing;
  flushing = (async () => {
    let sent = 0;
    for (const op of outbox.list()) {
      try {
        await runOp(op);
        offlineUntil = 0;
        outbox.remove(op.id);
        forget(op);
        sent++;
      } catch (e) {
        noteOffline(e);
        if (e.offline) break;
        outbox.setError(op.id, errorText(e));
      }
    }
    updateOutboxButton();
    if (sent) {
      toast(`⏳ 已上傳 ${sent} 筆離線紀錄`);
      const a = document.activeElement;
      if (!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) route();
    }
  })().finally(() => (flushing = null));
  return flushing;
}

function updateOutboxButton() {
  const n = outbox.count();
  const btn = document.getElementById("outbox-btn");
  btn.hidden = n === 0;
  btn.textContent = `⏳ ${n}`;
  btn.classList.toggle("has-error", outbox.list().some((o) => o.error));
}

async function viewOutbox() {
  const seq = routeSeq;
  titleEl.textContent = "待上傳";
  const ops = outbox.list();
  if (seq !== routeSeq) return; // the user moved on while this page was loading
  view.innerHTML = `<section class="card">
    <h2>⏳ 待上傳 ${ops.length} 筆</h2>
    <p class="muted">沒有網路時存的紀錄先放在這支手機，恢復連線或打開 app 時會自動依序上傳到 GitHub。</p>
    ${
      ops.length
        ? `<ul class="outbox-list">${ops
            .map(
              (o) => `<li data-id="${esc(o.id)}"><div class="outbox-text">${esc(outbox.describe(o))}${
                o.error ? `<p class="outbox-error">上傳失敗：${esc(o.error)}</p>` : ""
              }</div><button type="button" class="btn small ghost danger" data-del>刪除</button></li>`
            )
            .join("")}</ul>
      <div class="form-actions"><button type="button" class="btn primary" id="outbox-send">立即上傳</button></div>`
        : `<p>全部都上傳了。</p>`
    }
  </section>`;
  view.querySelector(".outbox-list")?.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-del]");
    if (!b) return;
    const id = b.closest("li").dataset.id;
    const op = outbox.list().find((o) => o.id === id);
    if (!op || !confirm(`刪除這筆還沒上傳的紀錄？\n\n${outbox.describe(op)}`)) return;
    outbox.remove(id);
    forget(op);
    updateOutboxButton();
    viewOutbox();
  });
  document.getElementById("outbox-send")?.addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    await flushOutbox();
    if (outbox.count()) toast(navigator.onLine === false ? "還是沒有網路，稍後會自動再試" : "有些紀錄還沒上傳，請看上面的說明", true);
    viewOutbox();
  });
}

// ---------- views ----------

const routes = {
  doms: viewDoms,
  habits: viewHabits,
  health: viewHealth,
  outbox: viewOutbox,
  projects: viewProjects,
  repairs: viewRepairs,
  today: viewToday,
  brief: (d) => viewToday(d, "brief"),
  review: (d) => viewToday(d, "review"),
  log: viewLog,
  weekly: viewWeekly,
  stats: viewStats,
  settings: viewSettings,
};

// Bumped on every navigation. A page that finishes loading after the user
// has moved on must not draw over the newer page.
let routeSeq = 0;

async function route() {
  routeSeq++;
  const [, name = "today", arg] = location.hash.split("/");
  const handler = routes[name] || viewToday;
  document.querySelectorAll("nav.tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === (name === "brief" || name === "review" || name === "weekly" ? "today" : name === "projects" ? "stats" : name)));
  if (!settings.token && name !== "settings") return viewSettings(null, true);
  try {
    await handler(arg && /^\d{4}-\d{2}-\d{2}$/.test(arg) ? arg : null);
  } catch (e) {
    view.innerHTML = `<div class="card error-card"><h2>出錯了</h2><p>${esc(errorText(e))}</p><button class="btn" id="retry">重試</button></div>`;
    document.getElementById("retry").addEventListener("click", () => document.getElementById("refresh").click());
  }
}

function dateNav(date, base) {
  const today = todayTaipei();
  return `<div class="datenav">
    <a class="icon-btn" href="#/${base}/${addDays(date, -1)}" aria-label="前一天">‹</a>
    <div class="datenav-label"><button type="button" class="date-btn" data-cal-open="${date}" data-cal-base="${base}" aria-label="選擇日期"><span class="date-lines"><span class="date-ym">${date.slice(0, 4)} 年 ${Number(date.slice(5, 7))} 月</span><strong>${Number(date.slice(8))} 日 星期${ZH_WEEKDAY[new Date(`${date}T00:00:00Z`).getUTCDay()]}<span class="caret">▼</span></strong></span></button>${date === today ? '<span class="pill">今天</span>' : `<a class="pill link" href="#/${base}/${today}">回到今天</a>`}</div>
    <a class="icon-btn" href="#/${base}/${addDays(date, 1)}" aria-label="後一天">›</a>
  </div>`;
}

function entryRow(e, { actions = false } = {}) {
  const end = endTime(e.time, e.hours);
  const tags = e.tags.filter((t) => !["done", "dropped", "moved"].includes(t));
  // sleep_q and doms_* are already spelled out in the text.
  const metrics = Object.entries(e.metrics).filter(([k]) => k !== "sleep_q" && !k.startsWith("doms_"));
  const status = e.category === "plan" ? (e.status === "done" ? "✓ 完成" : e.status === "dropped" ? "✗ 取消" : e.due ? `到期 ${e.due.slice(5).replace("-", "/")}` : "") : "";
  return `<li class="entry ${e.category === "plan" ? `plan ${e.status}` : ""}">
    <div class="entry-time">${e.time}${end ? `<i class="time-line" aria-hidden="true"></i><span><span class="sr-only">至 </span>${end}</span>` : ""}</div>
    <div class="entry-body">
      <div class="entry-text">${e.waiting ? `<span class="waiting" title="還沒上傳">⏳</span> ` : ""}${linkify(e.plain)}</div>
      <div class="entry-meta">
        <span class="cat"><i style="background:${seriesVar(e.category)}"></i>${esc(CATEGORY_LABEL[e.category] || e.category)}</span>
        ${e.hours ? `<span>${formatDuration(e.hours)}</span>` : ""}
        ${status ? `<span>${status}</span>` : ""}
        ${metrics.map(([k, v]) => `<span class="metric">${k === "crew" ? `👥 ${v} 人` : `${esc(k)} ${v}`}</span>`).join("")}
        ${tags.map((t) => `<span class="tag">#${esc(t)}</span>`).join("")}
      </div>
      ${
        actions
          ? `<div class="entry-actions">
          ${e.category === "plan" && e.status === "open" ? `<button class="link-btn" data-act="done">完成</button><button class="link-btn" data-act="dropped">取消計畫</button>` : ""}
          <button class="link-btn" data-act="edit">編輯</button><button class="link-btn danger" data-act="delete">刪除</button></div>`
          : ""
      }
    </div>
  </li>`;
}

// Escapes text and turns https links (Google Drive folders and files) into
// short tappable links.
function linkify(text) {
  return String(text)
    .split(/(https:\/\/[^\s，；、]+)/)
    .map((part, i) =>
      i % 2 ? `<a class="drive-link" href="${esc(part)}" target="_blank" rel="noopener">📁 雲端</a>` : esc(part)
    )
    .join("");
}

// Sleep quality, stored as [sleep_q=N] on the sleep entry.
const SLEEP_QUALITY = [["1", "佳"], ["2", "普通"], ["3", "差"]];
function sleepQualityLabel(v) {
  const hit = SLEEP_QUALITY.find(([k]) => k === String(v));
  return hit ? hit[1] : "";
}

function dayTotals(entries) {
  const by = {};
  let sleep = 0;
  let quality = "";
  for (const e of entries) {
    if (e.category === "sleep" && e.metrics && e.metrics.sleep_q) quality = sleepQualityLabel(e.metrics.sleep_q);
    if (!e.hours) continue;
    if (e.category === "sleep") sleep += e.hours;
    else by[e.category] = (by[e.category] || 0) + e.hours;
  }
  const parts = Object.entries(by).map(([c, h]) => `${CATEGORY_LABEL[c] || c} ${formatDuration(h)}`);
  const total = parts.length ? `合計：${parts.join("、")}` : "";
  return [total, sleep ? `昨晚睡眠 ${formatDuration(sleep)}${quality ? `（${quality}）` : ""}` : ""].filter(Boolean).join("・");
}

const EXERCISE_LABEL = Object.fromEntries(EXERCISES);

function minutesBetween(a, b) {
  const [ah, am] = a.split(":").map(Number);
  const [bh, bm] = b.split(":").map(Number);
  return (bh * 60 + bm - (ah * 60 + am) + 24 * 60) % (24 * 60);
}

async function viewToday(date, focus) {
  const seq = routeSeq;
  date = date || todayTaipei();
  titleEl.textContent = "今天";
  loading();
  const [brief, review, month, all, habitsText, planText] = await Promise.all([
    getText(`briefs/${date}.md`),
    getText(`reviews/${date}.md`),
    getMonth(date.slice(0, 7)),
    allLogs().catch(() => ({ entries: [] })),
    getText(HABITS_PATH).catch(() => null),
    getText(PLAN_PATH).catch(() => null),
  ]);
  const habits = parseHabits(habitsText);
  const exPlan = parsePlan(outbox.overlay(PLAN_PATH, planText));
  const day = month.days.get(date);
  const entries = day ? day.entries : [];
  const work = entries.filter((e) => e.category !== "plan");
  const plans = openCommitments(all.entries, date);
  const isToday = date === todayTaipei();

  if (seq !== routeSeq) return; // the user moved on while this page was loading
  view.innerHTML = `${dateNav(date, "today")}
  ${
    isToday
      ? `<section class="card weather" id="weather-card"><p class="muted">取得天氣中…</p></section>`
      : day && (day.weather || day.weatherEvening)
      ? `<section class="card weather">${day.weather ? `<p class="weather-saved">早上：${esc(day.weather)}</p>` : ""}${
          day.weatherEvening ? `<p class="weather-saved">晚上：${esc(day.weatherEvening)}</p>` : ""
        }</section>`
      : ""
  }
  <section class="card" id="sec-log">
    <div class="card-head"><h2>今天完成的事</h2><a class="btn small" href="#/log/${date}">＋ 記錄</a></div>
    ${
      work.length
        ? `<ul class="entries">${work.map((e) => entryRow(e)).join("")}</ul><p class="muted totals">${esc(dayTotals(work))}${day && day.mood ? `・心情 ${day.mood}` : ""}</p>`
        : `<p class="muted">${isToday ? "今天還沒有紀錄。" : "這天沒有紀錄。"}</p>`
    }
  </section>
  ${habits ? habitsCard(all.entries, date, habits, exPlan) : ""}
  ${isToday ? brushReminder(all.entries, date) : ""}
  ${
    plans.length
      ? `<section class="card"><h2>追問</h2><ul class="plain">${plans
          .map((p) => `<li>說好 ${p.due.slice(5).replace("-", "/")} 要${esc(p.plain)}，做了嗎？ <a href="#/log/${p.date}">去更新</a></li>`)
          .join("")}</ul></section>`
      : ""
  }
  <section class="card md" id="sec-brief">
    <h2>晨報</h2>
    ${brief ? renderMarkdown(brief) : `<p class="muted">${isToday ? "今天的晨報還沒產生（每天 07:40 後）。" : "這天沒有晨報。"}</p>`}
  </section>
  <section class="card md" id="sec-review">
    <h2>晚上回顧</h2>
    ${review ? renderMarkdown(review) : `<p class="muted">${isToday ? "晚上回顧還沒產生（每天 20:30 後）。" : "這天沒有晚上回顧。"}</p>`}
  </section>`;
  pinScamAlerts();
  view.querySelectorAll("[data-open-quick]").forEach((a) => a.addEventListener("click", () => requestQuick(a.dataset.openQuick)));
  bindTips(view);
  if (focus) document.getElementById(`sec-${focus}`)?.scrollIntoView({ block: "start" });
  if (isToday) loadWeather(date, day);
  if (isToday) pushNudge(seq);
}

// App notifications can stop without the phone saying so: Chrome or Android
// may reset the permission, or the push service may expire the subscription
// (the scheduled run then drops it from the repo). Show a banner at the top
// of the today page with a one-tap fix, unless the user turned them off here.
const PUSH_OFF_KEY = "pa-push-off";
const pushTurnedOff = () => {
  try {
    return localStorage.getItem(PUSH_OFF_KEY) === "1";
  } catch {
    return false;
  }
};
const setPushOff = (off) => {
  try {
    if (off) localStorage.setItem(PUSH_OFF_KEY, "1");
    else localStorage.removeItem(PUSH_OFF_KEY);
  } catch {
    // private mode: the banner may show again, which is harmless
  }
};

async function pushState() {
  const { sub, stale } = await currentSubscription();
  const text = sub ? await getText(PUSH_PATH).catch(() => undefined) : undefined;
  return nudgeKind({ sub, stale, permission: Notification.permission, text });
}

async function pushNudge(seq) {
  if (!pushSupported() || pushTurnedOff()) return;
  const state = await pushState().catch(() => "ok");
  if (state === "ok" || seq !== routeSeq) return;
  document.getElementById("push-nudge")?.remove();
  const el = document.createElement("section");
  el.id = "push-nudge";
  el.className = "card push-nudge";
  el.innerHTML =
    state === "denied"
      ? `<p><strong>🔕 App 通知被封鎖了</strong>，晨報和晚上回顧不會從 App 跳通知。</p><p class="muted">到手機設定 → 應用程式 →「助理」（或 Chrome）→ 通知，允許後回來。</p>`
      : `<p><strong>🔕 App 通知已關閉</strong>，晨報和晚上回顧不會從 App 跳通知。</p><div class="chips"><button type="button" class="btn primary small" id="push-nudge-on">重新開啟通知</button><a class="btn ghost small" href="#/settings">設定</a></div>`;
  const pinned = document.getElementById("pinned-alerts");
  if (pinned) pinned.after(el);
  else view.prepend(el);
  document.getElementById("push-nudge-on")?.addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    try {
      await enablePush(repo, { fresh: state === "dropped" });
      setPushOff(false);
      el.remove();
      toast("通知已重新開啟");
    } catch (e) {
      toast(errorText(e), true);
      ev.target.disabled = false;
    }
  });
}

// The brief and review put possible-scam mail in a yellow .scam-alert block;
// copy those blocks to the very top of the page so they are seen first.
function pinScamAlerts() {
  const found = [
    ["brief", "晨報"],
    ["review", "晚上回顧"],
  ].flatMap(([id, label]) => [...view.querySelectorAll(`#sec-${id} .scam-alert`)].map((el) => [id, label, el]));
  if (!found.length) return;
  const pin = document.createElement("div");
  pin.id = "pinned-alerts";
  for (const [id, label, el] of found) {
    const copy = el.cloneNode(true);
    copy.insertAdjacentHTML("beforeend", `<p class="scam-src"><a href="#/${id}/${view.querySelector(".date-btn")?.dataset.calOpen || ""}">在${label}中查看</a></p>`);
    pin.append(copy);
  }
  view.prepend(pin);
}

// Shows today's weather and, the first time each day, writes it to the log.
// "臺中市北屯區" -> ["臺中市", "北屯區"]: county on one line, town on the next.
function placeLines(place) {
  const m = /^(.{2,3}?[縣市])(.+)$/.exec(place || "");
  return m ? [m[1], m[2]] : [place || ""];
}

async function loadWeather(date, day, tapped = false, force = false) {
  const card = document.getElementById("weather-card");
  const place = placeSetting();
  const saved = force ? null : savedWeather();
  const permission = saved || (place.fixed && place.city) ? "granted" : await locationPermission();
  if (!tapped && permission === "prompt") {
    card.innerHTML = `<div class="weather-ask"><p class="muted">按一下取得目前位置的天氣，之後每天打開會自動顯示。</p>
      <button type="button" class="btn primary" id="weather-ask">📍 取得今天天氣</button></div>`;
    document.getElementById("weather-ask").addEventListener("click", () => {
      requestPositionNow();
      card.innerHTML = `<p class="muted">取得天氣中…</p>`;
      loadWeather(date, day, true);
    });
    return;
  }
  try {
    const w = await todayWeather({ useCity: permission === "denied" && !tapped, force });
    const readAt = (savedWeather() || {}).time;
    if (!card.isConnected) return;
    const today = describe(w.code);
    const now = describe(w.nowCode);
    card.innerHTML = `<div class="weather-row">
      <div class="weather-icon" aria-hidden="true">${now.icon}</div>
      <div class="weather-main"><strong>${w.now}°C</strong>${placeLines(w.place).map((l) => `<span>${esc(l)}</span>`).join("")}${w.fallback ? `<span>（${esc(w.fallback)}）</span>` : ""}</div>
      <div class="weather-day"><span>${today.icon} ${esc(w.dayText || today.text)}</span><span>${w.min}–${w.max}°C</span>${
        w.rain !== null && w.rain !== undefined ? `<span>降雨 ${w.rain}%</span>` : ""
      }</div>
    </div>${w.rain >= 50 ? `<p class="weather-tip">☂️ 今天降雨機率高，記得帶傘</p>` : ""}
    <p class="muted weather-when">${readAt ? `${readAt} 讀取・早上和晚上 20:30 後各更新一次` : ""}・資料來源 ${w.source === "中央氣象署" ? "中央氣象署" : w.source === "MET Norway" ? "MET Norway（備用）" : "Open-Meteo"}${w.cwaError ? `（氣象署失敗：${esc(w.cwaError)}）` : ""}<button type="button" class="link-btn" id="weather-refresh">立即更新</button></p>`;
    document.getElementById("weather-refresh").addEventListener("click", () => {
      requestPositionNow();
      card.innerHTML = `<p class="muted">取得天氣中…</p>`;
      loadWeather(date, day, true, true);
    });
    // One log line in the morning, one in the evening (after 20:30).
    const evening = isEvening();
    if (!day || !(evening ? day.weatherEvening : day.weather)) {
      if (navigator.onLine !== false) await writeLog(date, { a: "weather", line: weatherLine(w, nowTaipei(1), evening) });
    }
  } catch (e) {
    if (card.isConnected && day && (day.weatherEvening || day.weather)) {
      card.innerHTML = `<p class="weather-saved">${esc(day.weatherEvening || day.weather)}</p><p class="muted diag">目前抓不到位置，顯示今天稍早記錄的天氣</p>`;
      return;
    }
    if (card.isConnected) {
      const state = await locationPermission();
      card.innerHTML = `<p class="muted">天氣：${esc(e.message || "無法取得")}${
        /權限/.test(e.message) ? "。可以到設定 → 天氣地點選一個城市，定位不能用時改顯示那裡的天氣。" : ""
      }</p><p class="muted diag">${APP_VERSION}・${esc(diagnose())}・權限狀態 ${esc(state)}</p><p class="muted diag" id="net-probe">檢查網路連線中…</p><div class="form-actions"><button type="button" class="btn small" id="weather-retry">重試</button></div>`;
      probeHosts().then((rs) => {
        const el = document.getElementById("net-probe");
        if (el) el.innerHTML = rs.map((r) => `${r.ok ? "✅" : "❌"} ${esc(r.name)}${r.ok ? ` ${r.ms}ms` : `（${r.why}）`}`).join("<br>");
      });
      document.getElementById("weather-retry").addEventListener("click", () => {
        requestPositionNow();
        card.innerHTML = `<p class="muted">取得天氣中…</p>`;
        loadWeather(date, day, true);
      });
    }
  }
}

let logQuery = "";

const PHASE_NAME = Object.fromEntries(PHASES);

// The last few distinct work entries (same project, phase and text count once).
function recentWork(entries, n = 6) {
  const seen = new Set();
  const out = [];
  const sorted = entries
    .filter((e) => ["work", "meeting"].includes(e.category) && e.plain)
    .sort((a, b) => (a.date + a.time < b.date + b.time ? 1 : -1));
  for (const e of sorted) {
    const phase = (PHASES.find(([k]) => e.tags.includes(k)) || [""])[0];
    const key = `${e.project}|${phase}|${e.plain}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
    if (out.length >= n) break;
  }
  return out;
}

function recentLabel(e) {
  const phase = PHASES.find(([k]) => e.tags.includes(k));
  const head = [e.project, phase && e.project ? phase[1] : ""].filter(Boolean).join("・");
  const text = e.plain.length > 14 ? `${e.plain.slice(0, 14)}…` : e.plain;
  return head ? `${head}：${text}` : text;
}

// Every word must appear in the entry (text, project, category, phase, date).
function searchResults(entries, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const hay = (e) =>
    [e.text, e.project || "", CATEGORY_LABEL[e.category] || e.category, ...e.tags.map((t) => PHASE_NAME[t] || ""), e.date]
      .join(" ")
      .toLowerCase();
  const hits = entries.filter((e) => words.every((w) => hay(e).includes(w))).sort((a, b) => (a.date + a.time < b.date + b.time ? 1 : -1));
  if (!hits.length) return `<p class="muted">找不到符合「${esc(query)}」的紀錄。</p>`;
  const hours = hits.reduce((t, e) => t + (e.hours || 0), 0);
  const days = new Set(hits.map((e) => e.date)).size;
  const shown = hits.slice(0, 100);
  const mark = (text) => {
    let out = esc(text);
    for (const w of words) out = out.replace(new RegExp(esc(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), (m) => `<mark>${m}</mark>`);
    return out;
  };
  return `<p class="muted search-sum">${hits.length} 筆・${days} 天${hours ? `・共 ${formatDuration(hours)}` : ""}${hits.length > shown.length ? `（顯示最新 ${shown.length} 筆）` : ""}</p>
    <ul class="search-hits">${shown
      .map(
        (e) => `<li><a href="#/log/${e.date}">${zhDate(e.date)}</a> ${e.time}${e.hours ? `・${formatDuration(e.hours)}` : ""}・${esc(CATEGORY_LABEL[e.category] || e.category)}${
          e.project ? `・${mark(e.project)}` : ""
        }<br><span>${mark(e.plain)}</span></li>`
      )
      .join("")}</ul>`;
}

async function viewLog(date) {
  const seq = routeSeq;
  date = date || todayTaipei();
  titleEl.textContent = "日誌";
  loading();
  const [month, all, closed] = await Promise.all([getMonth(date.slice(0, 7)), allLogs(), closedProjects()]);
  const day = month.days.get(date);
  const entries = day ? day.entries : [];

  const tagCount = {};
  for (const e of all.entries) for (const t of e.tags) if (!["done", "dropped", "moved"].includes(t)) tagCount[t] = (tagCount[t] || 0) + 1;
  const recentTags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 16).map(([t]) => t);
  const metricNames = [...new Set(all.entries.flatMap((e) => Object.keys(e.metrics)))].filter((k) => k !== "sleep_q");

  const recent = recentWork(all.entries.filter((e) => !closed.has(e.project)));

  if (seq !== routeSeq) return; // the user moved on while this page was loading
  view.innerHTML = `${dateNav(date, "log")}
  <section class="card" id="search-card">
    <label class="search">🔍 搜尋所有日誌（內容、專案、標籤、階段）<input type="search" id="log-q" value="${esc(logQuery)}" placeholder="例如 迎廣 現場測試、程式" autocomplete="off"></label>
    <div id="log-results"></div>
  </section>
  <section class="card">
    <div class="card-head"><h2>這天的紀錄</h2><span class="muted">${entries.length} 筆</span></div>
    ${entries.length ? `<ul class="entries">${entries.map((e) => entryRow(e, { actions: true })).join("")}</ul><p class="muted totals">${esc(dayTotals(entries))}</p>` : `<p class="muted">還沒有紀錄。</p>`}
    <div class="mood"><span>心情</span>${[1, 2, 3, 4, 5]
      .map((n) => `<button class="mood-btn ${day && day.mood === n ? "on" : ""}" data-mood="${n}" aria-label="心情 ${n}">${n}</button>`)
      .join("")}</div>
  </section>
  <section class="card" id="quick-card">
    <h2>快速記錄</h2>
    <div class="chips">
      <button type="button" class="chip" data-quick="sleep">😴 睡眠</button>
      <button type="button" class="chip" data-quick="exercise">🏃 運動</button>
      <button type="button" class="chip" data-quick="meditation">🧘 冥想</button>
      <a class="chip" href="#/repairs/${date}">🔧 維修</a>
      <a class="chip" href="#/doms/${date}">💪 痠痛</a>
    </div>
    <form id="sleep-form" class="quick-form" hidden autocomplete="off">
      <p class="muted hint">睡眠記在起床的這一天（${zhDate(date, false)}）。</p>
      <div class="row">
        <label>就寢<input type="time" name="bed" required value="23:00"></label>
        <label>起床<input type="time" name="wake" required value="06:30"></label>
      </div>
      <p class="muted hint" id="sleep-length"></p>
      <label>睡眠狀況
        <div class="chips">${SLEEP_QUALITY.map(([v, l]) => `<label class="chip radio"><input type="radio" name="q" value="${v}">${l}</label>`).join("")}</div>
      </label>
      <div class="form-actions"><button type="submit" class="btn primary">儲存睡眠</button></div>
    </form>
    <form id="exercise-form" class="quick-form" hidden autocomplete="off">
      <label>項目
        <div class="chips" id="ex-chips">${EXERCISES.map(
          ([v, l], i) => `<button type="button" class="chip ${i === 0 ? "on" : ""}" data-ex="${v}">${l}</button>`
        ).join("")}${EXERCISE_PRESETS.map(([v, l]) => `<button type="button" class="chip" data-ex="${v}" data-name="${l}">${l}</button>`).join("")}</div>
      </label>
      <label id="ex-other-row" hidden>運動名稱<input type="text" name="other" placeholder="例如：爬山"></label>
      <div class="row">
        <label>開始<input type="time" name="start" required value="${nowTaipei()}"></label>
        <label>距離（公里，可不填）<input type="number" name="km" step="any" min="0" inputmode="decimal"></label>
      </div>
      <div class="row">
        <label>時長（小時）<input type="number" name="dh" min="0" max="24" step="1" inputmode="numeric" placeholder="0"></label>
        <label>（分鐘）<input type="number" name="dm" min="0" max="59" step="5" inputmode="numeric" value="30"></label>
      </div>
      <div class="form-actions"><button type="submit" class="btn primary">儲存運動</button></div>
    </form>
    <form id="meditation-form" class="quick-form" hidden autocomplete="off">
      <div class="row">
        <label>開始<input type="time" name="start" required value="${nowTaipei(1)}"></label>
      </div>
      <label>時長
        <div class="chips" id="med-chips">${MED_MINUTES.map((m) => `<button type="button" class="chip ${m === 10 ? "on" : ""}" data-med="${m}">${m} 分</button>`).join("")}</div>
      </label>
      <p class="muted hint">做不到完整的冥想時，1 分鐘生理嘆息也算：鼻子連吸兩口氣，再慢慢長長吐氣。</p>
      <div class="med-timer" id="med-timer" hidden>
        <div class="med-clock" id="med-clock">10:00</div>
        <p class="muted hint" id="med-cue">吸氣・再吸一口・長長吐氣</p>
        <button type="button" class="btn" id="med-stop">結束並儲存</button>
      </div>
      <div class="form-actions" id="med-actions"><button type="button" class="btn" id="med-start">⏱ 開始計時</button><button type="submit" class="btn primary">直接儲存</button></div>
    </form>
  </section>
  <section class="card" id="form-card">
    <h2 id="form-title">新增紀錄</h2>
    ${recent.length ? `<div id="recent-row"><span class="muted crew-label">最近的工作（點一下帶入）</span><div class="chips small" id="recent-chips">${recent
      .map((e, i) => `<button type="button" class="chip" data-recent="${i}">${esc(recentLabel(e))}</button>`)
      .join("")}</div></div>` : ""}
    <form id="entry-form" autocomplete="off">
      <div class="row">
        <label>開始<input type="time" name="start" required value="${nowTaipei()}"></label>
        <label>結束<input type="time" name="end"></label>
      </div>
      <div class="row">
        <label>或時長（小時）<input type="number" name="dh" min="0" max="24" step="1" inputmode="numeric" placeholder="0"></label>
        <label>（分鐘）<input type="number" name="dm" min="0" max="59" step="5" inputmode="numeric" placeholder="0"></label>
      </div>
      <label>分類
        <div class="chips" id="cat-chips">${CATEGORIES.map(
          ([v, l], i) => `<button type="button" class="chip ${i === 0 ? "on" : ""}" data-cat="${v}"><i style="background:${seriesVar(v)}"></i>${l}</button>`
        ).join("")}</div>
      </label>
      <label>內容<textarea name="text" rows="2" required placeholder="例如：製作控制盤，兩盤"></textarea></label>
      <div id="project-row">
        <label>專案（不含維修）<input type="text" name="project" list="project-names" placeholder="例如 客戶＋機台"></label>
        <datalist id="project-names">${[...new Set(all.entries.map((e) => e.project).filter((p) => p && !closed.has(p)))].map((p) => `<option value="${esc(p)}">`).join("")}</datalist>
        <div class="chips" id="phase-chips">${PHASES.map(([v, l]) => `<button type="button" class="chip" data-phase="${v}">${l}</button>`).join("")}</div>
        <div id="crew-row" hidden><span class="muted crew-label">人數（算人工時）</span>
          <div class="chips">${[1, 2, 3].map((n) => `<button type="button" class="chip" data-crew="${n}">${n} 人</button>`).join("")}</div>
        </div>
      </div>
      <label id="due-row" hidden>到期日<input type="date" name="due" value="${addDays(date, 1)}"></label>
      <label>標籤（客戶、專案；用空格分開）<input type="text" name="tags" placeholder="例如：客戶名 panel"></label>
      ${recentTags.length ? `<div class="chips small" id="tag-chips">${recentTags.map((t) => `<button type="button" class="chip" data-tag="${esc(t)}">#${esc(t)}</button>`).join("")}</div>` : ""}
      <div class="row">
        <label>數量名稱<input type="text" name="mname" list="metric-names" placeholder="例如 panels"></label>
        <label>數量<input type="number" name="mval" step="any" inputmode="decimal" placeholder="2"></label>
      </div>
      <datalist id="metric-names">${metricNames.map((m) => `<option value="${esc(m)}">`).join("")}</datalist>
      <div class="form-actions">
        <button type="button" class="btn ghost" id="cancel-edit" hidden>取消編輯</button>
        <button type="submit" class="btn primary" id="save-btn">儲存</button>
      </div>
    </form>
  </section>`;

  const form = document.getElementById("entry-form");
  let category = "work";
  let editing = null;
  let phase = null;
  let crew = 1;
  const setCrew = (n) => {
    crew = n;
    document.querySelectorAll("#crew-row .chip").forEach((b) => b.classList.toggle("on", Number(b.dataset.crew) === n));
  };
  const setPhase = (p) => {
    phase = p;
    document.querySelectorAll("#phase-chips .chip").forEach((b) => b.classList.toggle("on", b.dataset.phase === p));
    document.getElementById("crew-row").hidden = !CREW_PHASES.includes(p);
    if (!CREW_PHASES.includes(p)) setCrew(1);
    else setCrew(crew);
  };
  document.getElementById("crew-row").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-crew]");
    if (b) setCrew(Number(b.dataset.crew));
  });
  document.getElementById("phase-chips").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-phase]");
    if (b) setPhase(phase === b.dataset.phase ? null : b.dataset.phase);
  });

  const setCategory = (c) => {
    category = c;
    document.querySelectorAll("#cat-chips .chip").forEach((b) => b.classList.toggle("on", b.dataset.cat === c));
    document.getElementById("due-row").hidden = c !== "plan";
    document.getElementById("project-row").hidden = !["work", "meeting"].includes(c);
  };
  document.getElementById("cat-chips").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-cat]");
    if (b) setCategory(b.dataset.cat);
  });
  document.getElementById("tag-chips")?.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-tag]");
    if (!b) return;
    const tags = form.tags.value.split(/\s+/).filter(Boolean);
    const i = tags.indexOf(b.dataset.tag);
    if (i >= 0) tags.splice(i, 1);
    else tags.push(b.dataset.tag);
    form.tags.value = tags.join(" ");
    b.classList.toggle("on", i < 0);
  });

  const resetForm = () => {
    editing = null;
    form.reset();
    form.start.value = nowTaipei();
    form.due.value = addDays(date, 1);
    setCategory("work");
    document.querySelectorAll("#tag-chips .chip").forEach((b) => b.classList.remove("on"));
    document.getElementById("form-title").textContent = "新增紀錄";
    document.getElementById("save-btn").textContent = "儲存";
    document.getElementById("cancel-edit").hidden = true;
  };
  document.getElementById("cancel-edit").addEventListener("click", resetForm);

  // Fill the form from a recent entry; start time is now, the rest is copied.
  document.getElementById("recent-chips")?.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-recent]");
    if (!b) return;
    const e = recent[Number(b.dataset.recent)];
    resetForm();
    setCategory(e.category);
    form.text.value = e.plain;
    form.project.value = e.project || "";
    const tags = e.tags.filter((t) => !["done", "dropped", "moved"].includes(t) && !(e.project && PHASES.some(([k]) => k === t)));
    form.tags.value = tags.join(" ");
    document.querySelectorAll("#tag-chips .chip").forEach((c) => c.classList.toggle("on", tags.includes(c.dataset.tag)));
    crew = crewOf(e);
    setPhase(e.project ? (PHASES.find(([k]) => e.tags.includes(k)) || [null])[0] : null);
    if (e.hours) {
      form.dh.value = Math.floor(e.hours) || "";
      form.dm.value = Math.round((e.hours % 1) * 60) || "";
    }
    document.querySelectorAll("#recent-chips .chip").forEach((c) => c.classList.toggle("on", c === b));
    toast("已帶入，確認時間後按儲存");
  });

  // Search across every month already loaded for this page.
  const searchBox = document.getElementById("log-q");
  const showResults = () => {
    logQuery = searchBox.value;
    document.getElementById("log-results").innerHTML = searchResults(all.entries, logQuery);
  };
  let searchTimer;
  searchBox.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(showResults, 200);
  });
  if (logQuery) showResults();

  const busy = async (btn, fn) => {
    btn.disabled = true;
    const label = btn.textContent;
    btn.innerHTML = `<span class="spinner"></span>同步中`;
    try {
      await fn();
      return true;
    } catch (e) {
      toast(errorText(e), true);
      return false;
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  };

  const sleepForm = document.getElementById("sleep-form");
  const exForm = document.getElementById("exercise-form");
  const medForm = document.getElementById("meditation-form");
  let exercise = EXERCISES[0][0];
  let exerciseName = null;
  document.getElementById("quick-card").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-quick]");
    if (!b) return;
    const kind = b.dataset.quick;
    const forms = { sleep: sleepForm, exercise: exForm, meditation: medForm };
    for (const [k, f] of Object.entries(forms)) f.hidden = k !== kind || !f.hidden;
    document.querySelectorAll("[data-quick]").forEach((c) => c.classList.toggle("on", c === b && !forms[kind].hidden));
  });
  const showSleep = () => {
    const mins = minutesBetween(sleepForm.bed.value, sleepForm.wake.value);
    document.getElementById("sleep-length").textContent = mins ? `共 ${formatDuration(mins / 60)}` : "";
  };
  sleepForm.addEventListener("input", showSleep);
  showSleep();
  sleepForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const mins = minutesBetween(sleepForm.bed.value, sleepForm.wake.value);
    if (!mins) return toast("就寢和起床時間不能一樣", true);
    const q = sleepForm.q.value;
    const line = buildEntryLine({
      time: sleepForm.bed.value,
      category: "sleep",
      hours: mins / 60,
      text: q ? `睡眠・${sleepQualityLabel(q)}` : "睡眠",
      metrics: q ? [["sleep_q", q]] : [],
    });
    const ok = await busy(sleepForm.querySelector("button[type=submit]"), () => writeLog(date, { a: "add", line }));
    if (ok) {
      toast("睡眠已記錄");
      viewLog(date);
    }
  });
  document.getElementById("ex-chips").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-ex]");
    if (!b) return;
    exercise = b.dataset.ex;
    exerciseName = b.dataset.name || null;
    document.querySelectorAll("#ex-chips .chip").forEach((c) => c.classList.toggle("on", c === b));
    document.getElementById("ex-other-row").hidden = exercise !== "other";
  });
  exForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const hours = (parseFloat(exForm.dh.value) || 0) + (parseFloat(exForm.dm.value) || 0) / 60;
    if (!hours) return toast("請填運動時長", true);
    const name = exercise === "other" ? exForm.other.value.trim() || "運動" : exerciseName || EXERCISE_LABEL[exercise];
    const km = parseFloat(exForm.km.value);
    const line = buildEntryLine({
      time: exForm.start.value,
      category: "exercise",
      hours,
      text: name,
      tags: [exercise],
      metrics: km > 0 ? [["km", km]] : [],
    });
    const ok = await busy(exForm.querySelector("button[type=submit]"), () => writeLog(date, { a: "add", line }));
    if (ok) {
      toast(`${name}已記錄`);
      viewLog(date);
    }
  });

  wireMeditation(medForm, date, busy);
  const quick = consumeQuickRequest();
  if (quick) document.querySelector(`#quick-card [data-quick="${quick}"]`)?.click();

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const start = form.start.value;
    let hours = null;
    if (form.end.value) {
      let mins = daysToMinutes(form.end.value) - daysToMinutes(start);
      if (mins <= 0) mins += 24 * 60;
      hours = mins / 60;
    } else if (form.dh.value || form.dm.value) {
      hours = (parseFloat(form.dh.value) || 0) + (parseFloat(form.dm.value) || 0) / 60;
    }
    if (category === "plan") hours = null;
    const metrics = [];
    if (form.mname.value.trim() && form.mval.value !== "") {
      metrics.push([form.mname.value.trim().toLowerCase().replace(/\s+/g, "_"), parseFloat(form.mval.value)]);
    }
    if (["work", "meeting"].includes(category) && CREW_PHASES.includes(phase) && crew > 1) metrics.push(["crew", crew]);
    const line = buildEntryLine({
      time: start,
      category,
      hours,
      text: form.text.value.trim(),
      tags: [
        ...new Set([
          ...form.tags.value.split(/\s+/).filter(Boolean).map(normalizeTag).filter((t) => !PHASES.some(([k]) => k === t)),
          ...(["work", "meeting"].includes(category) && form.project.value.trim() && phase ? [phase] : []),
        ]),
      ],
      metrics,
      due: category === "plan" ? form.due.value : null,
      project: ["work", "meeting"].includes(category) ? form.project.value : "",
    });
    const old = editing;
    const ok = await busy(document.getElementById("save-btn"), () =>
      writeLog(date, old ? { a: "replace", old, line } : { a: "add", line })
    );
    if (ok) {
      toast(old ? "已更新並同步到 GitHub" : "已儲存並同步到 GitHub");
      viewLog(date);
    }
  });

  view.querySelector(".entries")?.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-act]");
    if (!btn) return;
    const idx = [...view.querySelectorAll(".entries .entry")].indexOf(btn.closest(".entry"));
    const e = entries[idx];
    const act = btn.dataset.act;
    if (act === "edit") {
      editing = e.line;
      form.start.value = e.time;
      form.end.value = endTime(e.time, e.hours) || "";
      form.dh.value = form.dm.value = "";
      form.text.value = e.plain;
      form.tags.value = e.tags.filter((t) => !["done", "dropped", "moved"].includes(t) && !(e.project && PHASES.some(([k]) => k === t))).join(" ");
      form.project.value = e.project || "";
      setPhase(e.project ? (PHASES.find(([k]) => e.tags.includes(k)) || [null])[0] : null);
      const [m] = Object.entries(e.metrics).filter(([k]) => k !== "crew");
      crew = crewOf(e);
      form.mname.value = m ? m[0] : "";
      form.mval.value = m ? m[1] : "";
      if (e.due) form.due.value = e.due;
      setCategory(e.category);
      document.getElementById("form-title").textContent = "編輯紀錄";
      document.getElementById("save-btn").textContent = "更新";
      document.getElementById("cancel-edit").hidden = false;
      document.getElementById("form-card").scrollIntoView({ behavior: "smooth" });
      return;
    }
    if (act === "delete" && !confirm(`刪除這筆紀錄？\n\n${e.time} ${e.plain}`)) return;
    const newLine = act === "delete" ? null : `${e.line} #${act}`;
    const ok = await busy(btn, () => writeLog(date, { a: "replace", old: e.line, line: newLine }));
    if (ok) {
      toast(act === "delete" ? "已刪除" : act === "done" ? "已標為完成" : "已取消計畫");
      viewLog(date);
    }
  });

  view.querySelector(".mood").addEventListener("click", async (ev) => {
    const b = ev.target.closest("[data-mood]");
    if (!b) return;
    const mood = day && day.mood === Number(b.dataset.mood) ? null : Number(b.dataset.mood);
    const ok = await busy(b, () => writeLog(date, { a: "mood", mood }));
    if (ok) {
      toast(mood ? `心情 ${mood} 已記錄` : "已清除心情");
      viewLog(date);
    }
  });
}

function daysToMinutes(t) {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

// ---------- muscle soreness (DOMS) ----------

// One entry per day: "- HH:MM · health · 肌肉痠痛：胸肌 中、股四頭肌 輕 #doms [doms_chest=2] [doms_quads=1]"
const DOMS_LEVELS = [[1, "輕"], [2, "中"], [3, "重"]];
const MUSCLE_LABEL = Object.fromEntries(MUSCLES);

function domsOf(e) {
  const out = {};
  for (const [k, v] of Object.entries(e.metrics)) if (k.startsWith("doms_") && v > 0) out[k.slice(5)] = Math.min(3, Math.round(v));
  return out;
}

function domsText(levels) {
  return MUSCLES.filter(([k]) => levels[k])
    .map(([k, l]) => `${l} ${DOMS_LEVELS[levels[k] - 1][1]}`)
    .join("、");
}

function muscleSvg(shapes, levels, label, side, hidden) {
  return `<figure class="body-map" data-side="${side}" ${hidden ? "hidden" : ""}><svg viewBox="0 0 100 ${side === "front" ? 200 : 220}" role="group" aria-label="${label}">${shapes
    .map(([k, pts]) =>
      k
        ? `<polygon class="m lv${levels[k] || 0}" data-m="${k}" points="${pts}"><title>${esc(MUSCLE_LABEL[k])}</title></polygon>`
        : `<polygon class="m-off" points="${pts}"/>`
    )
    .join("")}${
    side === "front" // mirror view: the figure's right side is on the viewer's left
      ? `<text class="side-tag" x="6" y="14" aria-hidden="true">右</text><text class="side-tag" x="94" y="14" aria-hidden="true">左</text>`
      : ""
  }</svg></figure>`;
}

const DOMS_SIDE_KEY = "pa-app.doms-side";
function domsSide() {
  try {
    return localStorage.getItem(DOMS_SIDE_KEY) === "back" ? "back" : "front";
  } catch {
    return "front";
  }
}
const FRONT_KEYS = new Set(FRONT.map(([k]) => k).filter(Boolean));

// ---------- health ----------

const BRUSH_TAG = "toothbrush";
const BRUSH_DAYS = 30;

function brushChanges(entries) {
  return entries.filter((e) => e.tags.includes(BRUSH_TAG)).sort((a, b) => (a.date + a.time < b.date + b.time ? 1 : -1));
}

// ---------- 習慣: exercise, meditation, reading ----------

const HABIT_TABS = [
  ["exercise", "🏃 運動"],
  ["meditation", "🧘 冥想"],
  ["reading", "📖 閱讀"],
];
const HABIT_TAB_KEY = "pa-app.habit-tab";
const PRACTICE = {
  meditation: { label: "冥想", minutes: [1, 5, 10, 15, 20, 30], def: 10, placeholder: "例如：呼吸練習 10 分鐘，專注在身體感覺", verb: "冥想" },
  reading: { label: "閱讀", minutes: [10, 15, 20, 30, 45, 60], def: 30, placeholder: "例如：《書名》第 3 章，重點是…", verb: "閱讀" },
};
// Defaults when notes/habits.md is missing.
const DEFAULT_HABITS = { weekStarts: "sun", exerciseDays: [], exercisePerWeek: 0, gymPerWeek: 0, gymDays: [], meditationTime: null };
let habitPeriod = "week";
let habitRef = null;

function habitTab() {
  const sub = location.hash.split("/")[2];
  if (HABIT_TABS.some(([k]) => k === sub)) {
    try {
      localStorage.setItem(HABIT_TAB_KEY, sub);
    } catch {}
    return sub;
  }
  try {
    const saved = localStorage.getItem(HABIT_TAB_KEY);
    if (HABIT_TABS.some(([k]) => k === saved)) return saved;
  } catch {}
  return "exercise";
}

const minText = (m) => (m >= 60 ? formatDuration(m / 60) : `${m} 分`);

async function viewHabits() {
  const seq = routeSeq;
  titleEl.textContent = "習慣";
  loading();
  const [{ entries }, habitsText, planText] = await Promise.all([
    allLogs(),
    getText(HABITS_PATH).catch(() => null),
    getText(PLAN_PATH).catch(() => null),
  ]);
  if (seq !== routeSeq) return; // the user moved on while this page was loading
  const targets = parseHabits(habitsText) || DEFAULT_HABITS;
  const plan = parsePlan(outbox.overlay(PLAN_PATH, planText));
  const tab = habitTab();
  const today = todayTaipei();
  if (!habitRef) habitRef = today;
  const [start, end] = periodRange(habitPeriod, habitRef, targets);
  const atNow = today >= start && today <= end;
  const head = `<div class="segmented stats-switch">${HABIT_TABS.map(([k, l]) => `<a href="#/habits/${k}" class="${tab === k ? "on" : ""}">${l}</a>`).join("")}</div>
  <div class="segmented period-switch">${PERIODS.map(([k, l]) => `<button type="button" data-period="${k}" class="${habitPeriod === k ? "on" : ""}">${l}</button>`).join("")}</div>
  <div class="datenav">
    <button type="button" class="icon-btn" data-shift="-1" aria-label="上一期">‹</button>
    <div class="datenav-label"><strong id="period-label">${esc(periodLabel(habitPeriod, start, end))}</strong>${atNow ? "" : `<button type="button" class="pill link" data-shift="0">回到本${PERIODS.find(([k]) => k === habitPeriod)[1]}</button>`}</div>
    <button type="button" class="icon-btn" data-shift="1" aria-label="下一期" ${end >= today ? "disabled" : ""}>›</button>
  </div>`;
  const body = tab === "exercise" ? habitExercise(entries, plan, targets, start, end, today) : habitPractice(entries, tab, targets, start, end, today);
  view.innerHTML = head + body;
  view.querySelectorAll("[data-period]").forEach((b) =>
    b.addEventListener("click", () => {
      habitPeriod = b.dataset.period;
      viewHabits();
    })
  );
  view.querySelectorAll("[data-shift]").forEach((b) =>
    b.addEventListener("click", () => {
      const n = Number(b.dataset.shift);
      habitRef = n === 0 ? today : shiftPeriod(habitPeriod, habitRef, n, targets);
      viewHabits();
    })
  );
  if (tab === "exercise") wirePlanForm(plan, targets, start);
  else wirePracticeForm(tab, today);
  bindTips(view);
}

function tile(label, value, sub = "") {
  return `<div class="tile"><span>${esc(label)}</span><strong>${value}${sub ? `<small> ${sub}</small>` : ""}</strong></div>`;
}

function habitExercise(entries, plan, targets, start, end, today) {
  const s = exerciseStats(entries, plan, start, end, today, targets);
  const exDays = exerciseDays(entries);
  let html = "";
  if (habitPeriod === "week") {
    const week = plan.get(start) || new Map();
    const rows = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, i);
      const p = week.get(d) || { type: "", note: "" };
      const done = exDays.get(d) || [];
      const isExDay = targets.exerciseDays.includes(["sun", "mon", "tue", "wed", "thu", "fri", "sat"][new Date(`${d}T00:00:00Z`).getUTCDay()]);
      const actual = done.length
        ? `<span class="plan-done">✓ ${esc(done.map((x) => `${EXERCISE_LABEL[x.type] || x.type}${x.hours ? ` ${formatDuration(x.hours)}` : ""}`).join("、"))}</span>`
        : p.type && p.type !== "rest" && d < today
        ? `<span class="plan-miss">✗ 沒有紀錄</span>`
        : `<span class="muted">—</span>`;
      rows.push(`<div class="plan-row${d === today ? " today" : ""}${isExDay ? " exday" : ""}" data-date="${d}">
        <div class="plan-day"><strong>${ZH_WEEKDAY[new Date(`${d}T00:00:00Z`).getUTCDay()]}</strong><span class="muted">${md(d)}</span></div>
        <select name="type" aria-label="${md(d)} 項目"><option value="">—</option>${PLAN_TYPES.map(([k, l]) => `<option value="${k}" ${p.type === k ? "selected" : ""}>${l}</option>`).join("")}</select>
        <input name="note" type="text" value="${esc(p.note)}" placeholder="備註" aria-label="${md(d)} 備註">
        <div class="plan-actual">${actual}</div>
      </div>`);
    }
    const prevWeek = plan.get(addDays(start, -7));
    html += `<section class="card"><div class="card-head"><h2>週計劃</h2>${prevWeek && !plan.get(start) ? `<button type="button" class="btn small" id="plan-copy">帶入上週</button>` : ""}</div>
      <form id="plan-form" autocomplete="off">${rows.join("")}
        <p class="muted hint">${sessionTarget(targets) ? `本週目標 ${sessionTarget(targets)} 次${targets.gymPerWeek ? `（重訓 ${targets.gymPerWeek} 次）` : ""}，從做得到的量開始，達成再加；底色是可以運動的日子。` : ""}右邊是實際記錄，記運動：日誌 → 快速記錄 → 🏃 運動。</p>
        <div class="form-actions"><button type="submit" class="btn primary">儲存週計劃</button></div>
      </form></section>`;
  }
  const doneRate = s.plannedSoFar ? `${Math.round((s.planDone / s.plannedSoFar) * 100)}%` : "—";
  html += `<div class="tiles">
    ${tile("運動天數", s.days, `/ 目標 ${s.sessionTarget} 天`)}
    ${tile("計劃完成", s.plannedSoFar ? `${s.planDone}/${s.plannedSoFar}` : "—", s.plannedSoFar ? doneRate : s.planned ? "還沒到" : "沒有計劃")}
    ${tile("重訓", s.gym, `/ 目標 ${s.gymTarget} 次`)}
    ${tile("總時間", s.minutes ? minText(s.minutes) : "0", `${s.sessions} 次`)}
  </div>`;
  if (habitPeriod === "month") html += `<section class="card"><div class="gym-cal">${gymCalendar(exDays, start.slice(0, 7), today)}</div></section>`;
  const types = Object.entries(s.byType).sort((a, b) => b[1].minutes - a[1].minutes || b[1].n - a[1].n);
  html += types.length
    ? `<section class="card"><h2>運動項目</h2>${barList(types.map(([k, v]) => ({ label: EXERCISE_LABEL[k] || k, color: seriesVar("exercise"), value: v.minutes || v.n / 100, text: `${v.minutes ? minText(v.minutes) + "・" : ""}${v.n} 次` })))}</section>`
    : `<section class="card"><p class="muted">這段期間沒有運動紀錄。</p></section>`;
  if (habitPeriod !== "week") {
    html += `<section class="card"><h2>每週運動時間</h2>${barChart(
      s.weeks.map((w) => ({ label: md(w.start), value: w.minutes / 60, tip: `${md(w.start)}–${md(w.end)}：${w.sessions} 天・${minText(w.minutes)}・重訓 ${w.gym}${w.planned ? `・計劃 ${w.planDone}/${w.planned}` : ""}` })),
      { color: seriesVar("exercise"), label: "每週運動時數長條圖" }
    )}
    <table class="week-table"><thead><tr><th>週</th><th>天數</th><th>時間</th><th>重訓</th><th>計劃</th></tr></thead><tbody>${s.weeks
      .map((w) => `<tr><td>${md(w.start)}–${md(w.end)}</td><td>${w.sessions}</td><td>${w.minutes ? minText(w.minutes) : "—"}</td><td>${w.gym}</td><td>${w.planned ? `${w.planDone}/${w.planned}` : "—"}</td></tr>`)
      .join("")}</tbody></table></section>`;
  }
  return html;
}

function gymCalendar(days, month, today) {
  const start = `${month}-01`;
  const end = monthEnd(month);
  const lead = (new Date(`${start}T00:00:00Z`).getUTCDay() + 6) % 7;
  let cells = WEEKDAYS.map((w) => `<div class="gym-cal-head">${w}</div>`).join("") + `<div class="gym-cal-blank"></div>`.repeat(lead);
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const list = days.get(d) || [];
    const types = [...new Set(list.map((x) => x.type))];
    const cls = ["gym-cal-day", list.length ? "on" : "", d === today ? "today" : "", d > today ? "future" : ""].filter(Boolean).join(" ");
    const tip = list.length ? `${md(d)}（${weekdayOf(d)}）${list.map((x) => `${EXERCISE_LABEL[x.type] || x.type}${x.hours ? ` ${formatDuration(x.hours)}` : ""}`).join("、")}` : "";
    cells += `<div class="${cls}"${tip ? ` data-tip="${esc(tip)}"` : ""}><span class="gym-cal-n">${parseInt(d.slice(8), 10)}</span>${
      types.length ? `<span class="gym-cal-t">${esc(types.length > 1 ? types.map((t) => (EXERCISE_LABEL[t] || t)[0]).join("") : EXERCISE_LABEL[types[0]] || types[0])}</span>` : ""
    }</div>`;
  }
  return cells;
}

function wirePlanForm(plan, targets, week) {
  const f = document.getElementById("plan-form");
  if (!f) return;
  document.getElementById("plan-copy")?.addEventListener("click", () => {
    const prev = plan.get(addDays(week, -7));
    f.querySelectorAll(".plan-row").forEach((row) => {
      const p = prev.get(addDays(row.dataset.date, -7));
      row.querySelector("[name=type]").value = p ? p.type : "";
      row.querySelector("[name=note]").value = p ? p.note : "";
    });
    toast("已帶入上週計劃，記得儲存");
  });
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const days = [...f.querySelectorAll(".plan-row")].map((row) => ({
      date: row.dataset.date,
      type: row.querySelector("[name=type]").value,
      note: row.querySelector("[name=note]").value.trim(),
    }));
    const btn = f.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      const how = await save({ kind: "plan", week, days });
      toast(how === "queued" ? "週計劃已存在手機，有網路時上傳" : "週計劃已儲存");
      viewHabits();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      btn.disabled = false;
    }
  });
}

function habitPractice(entries, cat, targets, start, end, today) {
  const P = PRACTICE[cat];
  const s = practiceStats(entries, cat, start, end, today);
  const todays = entries.filter((e) => e.category === cat && e.date === today);
  let html = `<section class="card" id="practice-card">
    <h2>今天的${P.label}</h2>
    ${todays.length ? `<ul class="entries">${todays.map((e) => entryRow(e)).join("")}</ul>` : `<p class="muted">今天還沒有${P.label}紀錄。</p>`}
    <form id="practice-form" autocomplete="off">
      <label>今天做了什麼<textarea name="text" rows="3" placeholder="${esc(P.placeholder)}"></textarea></label>
      <div class="row"><label>時間<input type="time" name="start" required value="${nowTaipei(1)}"></label></div>
      <label>時長
        <div class="chips" id="practice-chips">${P.minutes.map((m) => `<button type="button" class="chip ${m === P.def ? "on" : ""}" data-min="${m}">${minText(m)}</button>`).join("")}</div>
      </label>
      <div class="form-actions">${cat === "meditation" ? `<a class="btn" href="#/log/${today}" data-open-quick="meditation">⏱ 用計時器</a>` : ""}<button type="submit" class="btn primary">儲存${P.label}</button></div>
    </form>
  </section>`;
  html += `<div class="tiles">
    ${tile(`${P.label}天數`, s.days, `/ ${s.daysSoFar} 天`)}
    ${tile("總時間", s.minutes ? minText(s.minutes) : "0", `${s.sessions} 次`)}
    ${tile("平均每天", s.avg ? minText(s.avg) : "—")}
    ${tile("最長連續", s.longest, `天・目前 ${s.current} 天`)}
  </div>`;
  const bars =
    habitPeriod === "quarter"
      ? (() => {
          const out = [];
          for (let w = weekStart(start, targets); w <= end; w = addDays(w, 7)) {
            const we = addDays(w, 6);
            const list = s.daily.filter((d) => d.date >= w && d.date <= we);
            const mins = list.reduce((a, d) => a + d.minutes, 0);
            out.push({ label: md(w < start ? start : w), value: mins, tip: `${md(w < start ? start : w)}–${md(we > end ? end : we)}：${list.filter((d) => d.minutes).length} 天・${minText(mins)}` });
          }
          return out;
        })()
      : s.daily.map((d) => ({ label: habitPeriod === "week" ? ZH_WEEKDAY[new Date(`${d.date}T00:00:00Z`).getUTCDay()] : String(Number(d.date.slice(8))), value: d.minutes, tip: `${md(d.date)}：${d.minutes ? minText(d.minutes) : "沒有"}` }));
  html += `<section class="card"><h2>${habitPeriod === "quarter" ? "每週" : "每天"}${P.label}時間（分鐘）</h2>${barChart(bars, { color: cat === "reading" ? "var(--series-7)" : "var(--series-3)", label: `${P.label}時間長條圖` })}</section>`;
  const notes = s.notes.slice().reverse().slice(0, habitPeriod === "quarter" ? 40 : 100);
  html += `<section class="card"><h2>做了什麼</h2>${
    notes.length
      ? `<ul class="plain practice-notes">${notes.map((n) => `<li><span class="muted">${md(n.date)}（${weekdayOf(n.date)}）${n.time}・${minText(n.minutes)}</span><br>${esc(n.text)}</li>`).join("")}</ul>`
      : `<p class="muted">這段期間沒有紀錄。</p>`
  }</section>`;
  return html;
}

function wirePracticeForm(cat, today) {
  const P = PRACTICE[cat];
  const f = document.getElementById("practice-form");
  let minutes = P.def;
  document.getElementById("practice-chips").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-min]");
    if (!b) return;
    minutes = Number(b.dataset.min);
    f.querySelectorAll("[data-min]").forEach((c) => c.classList.toggle("on", c === b));
  });
  view.querySelectorAll("[data-open-quick]").forEach((a) => a.addEventListener("click", () => requestQuick(a.dataset.openQuick)));
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const text = f.text.value.replace(/\s+/g, " ").trim() || P.label;
    const line = buildEntryLine({ time: f.start.value, category: cat, hours: minutes / 60, text });
    const btn = f.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      const how = await writeLog(today, { a: "add", line });
      toast(how === "queued" ? `${P.label}已存在手機，有網路時上傳` : `${P.label} ${minText(minutes)}已記錄`);
      viewHabits();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      btn.disabled = false;
    }
  });
}

// ---------- meditation and weekly habits ----------

const MED_MINUTES = [1, 3, 5, 10, 15, 20];
const QUICK_KEY = "pa-app.open-quick";

// The today page's 🧘 button opens the log page with the meditation form open.
function requestQuick(kind) {
  try {
    sessionStorage.setItem(QUICK_KEY, kind);
  } catch {}
}
function consumeQuickRequest() {
  try {
    const kind = sessionStorage.getItem(QUICK_KEY);
    sessionStorage.removeItem(QUICK_KEY);
    return kind;
  } catch {
    return null;
  }
}

let medTimer = null; // { start, end, minutes, interval, lock }
function stopMedTimer() {
  if (!medTimer) return;
  clearInterval(medTimer.interval);
  medTimer.lock?.release?.().catch(() => {});
  medTimer = null;
}

function wireMeditation(f, date, busy) {
  stopMedTimer();
  let minutes = 10;
  const clock = document.getElementById("med-clock");
  const timerBox = document.getElementById("med-timer");
  const actions = document.getElementById("med-actions");
  const save = async (mins, btn) => {
    const line = buildEntryLine({ time: f.start.value, category: "meditation", hours: mins / 60, text: "冥想" });
    const ok = await busy(btn, () => writeLog(date, { a: "add", line }));
    if (ok) {
      toast(`冥想 ${mins} 分鐘已記錄`);
      viewLog(date);
    }
    return ok;
  };
  document.getElementById("med-chips").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-med]");
    if (!b || medTimer) return;
    minutes = Number(b.dataset.med);
    f.querySelectorAll("[data-med]").forEach((c) => c.classList.toggle("on", c === b));
  });
  f.addEventListener("submit", (ev) => {
    ev.preventDefault();
    save(minutes, f.querySelector("button[type=submit]"));
  });
  const show = () => {
    if (!medTimer || !document.body.contains(clock)) return stopMedTimer();
    const left = Math.max(0, Math.ceil((medTimer.end - Date.now()) / 1000));
    clock.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    if (left === 0) finish(medTimer.minutes);
  };
  const finish = (mins) => {
    stopMedTimer();
    try {
      navigator.vibrate?.([200, 100, 200]);
    } catch {}
    save(mins, document.getElementById("med-stop"));
  };
  document.getElementById("med-start").addEventListener("click", async () => {
    f.start.value = nowTaipei(1);
    medTimer = { start: Date.now(), end: Date.now() + minutes * 60000, minutes, interval: setInterval(show, 250), lock: null };
    timerBox.hidden = false;
    actions.hidden = true;
    show();
    try {
      medTimer.lock = await navigator.wakeLock?.request("screen");
    } catch {}
  });
  document.getElementById("med-stop").addEventListener("click", () => {
    if (!medTimer) return;
    finish(Math.max(1, Math.round((Date.now() - medTimer.start) / 60000)));
  });
}

function habitsCard(entries, date, targets, plan) {
  const today = todayTaipei();
  const w = habitWeek(entries, date, today, targets, plan);
  const exCell = (d) => {
    if (d.exercise.length) {
      const tip = `${md(d.date)}（${d.weekdayZh}）${d.exercise.map((x) => `${x.plain || EXERCISE_LABEL[x.type] || x.type}${x.minutes ? ` ${x.minutes} 分` : ""}`).join("、")}`;
      return `<span class="hb on${d.gym ? " gym" : ""}" data-tip="${esc(tip)}">${d.gym ? "💪" : "✓"}</span>`;
    }
    if (!d.exerciseDay) return `<span class="hb rest" title="休息日">·</span>`;
    return d.status === "past" ? `<span class="hb miss" title="沒有紀錄">✗</span>` : `<span class="hb todo" title="運動日">○</span>`;
  };
  const medCell = (d) =>
    d.meditated
      ? `<span class="hb on" data-tip="${esc(`${md(d.date)}（${d.weekdayZh}）冥想 ${d.meditationMinutes} 分`)}">✓</span>`
      : d.status === "past"
      ? `<span class="hb miss" title="沒有紀錄">✗</span>`
      : `<span class="hb todo">○</span>`;
  // Reading has no daily target: a day without reading is not a miss.
  const readCell = (d) =>
    d.readingMinutes
      ? `<span class="hb on read" data-tip="${esc(`${md(d.date)}（${d.weekdayZh}）閱讀 ${d.readingMinutes} 分`)}">✓</span>`
      : d.status === "past"
      ? `<span class="hb rest" title="沒有閱讀">·</span>`
      : `<span class="hb todo">○</span>`;
  const head = w.days.map((d) => `<span class="hh${d.date === today ? " now" : ""}">${d.weekdayZh}</span>`).join("");
  const td = w.days.find((d) => d.date === today);
  const hints = [];
  if (td && td.exerciseDay && !td.exercise.length) {
    hints.push(w.exercise.suggestGym ? `今天運動日，建議重訓（本週還差 ${w.exercise.gymNeeded} 次）` : "今天運動日");
  }
  if (td && !td.meditated) hints.push(`${w.targets.meditationTime || "晚上"} 冥想`);
  return `<section class="card habits" id="sec-habits">
    <div class="card-head"><h2>運動・冥想・閱讀 <small class="muted">${md(w.start)}–${md(w.end)}</small></h2><a class="btn small" href="#/weekly">📅 週回顧</a></div>
    <div class="habit-grid"><span class="hl"></span>${head}<span class="hl">運動</span>${w.days.map(exCell).join("")}<span class="hl">冥想</span>${w.days.map(medCell).join("")}<span class="hl">閱讀</span>${w.days.map(readCell).join("")}</div>
    <p class="muted totals">運動 ${w.exercise.sessions}/${w.targets.sessions}（重訓 ${w.exercise.gym}/${w.targets.gym}）・冥想 ${w.meditation.days}/${w.meditation.daysSoFar} 天${w.meditation.streak > 1 ? `・連續 ${w.meditation.streak} 天` : ""}・閱讀 ${w.reading.days} 天${w.reading.minutes ? `（${w.reading.minutes} 分）` : ""}</p>
    ${
      date === today
        ? `${hints.length ? `<p class="habit-hint">${esc(hints.join("・"))}</p>` : ""}<div class="chips"><a class="chip" href="#/log/${today}" data-open-quick="exercise">🏃 記運動</a><a class="chip" href="#/habits/meditation">🧘 冥想</a><a class="chip" href="#/habits/reading">📖 閱讀</a><a class="chip" href="#/habits/exercise">🗓️ 週計劃</a></div>`
        : ""
    }
  </section>`;
}

async function viewWeekly(date) {
  const seq = routeSeq;
  titleEl.textContent = "每週回顧";
  loading();
  const names = await remoteList("weekly");
  const files = names.filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).map((n) => n.slice(0, 10)).sort();
  date = date || files[files.length - 1] || null;
  const text = date ? await getText(`weekly/${date}.md`) : null;
  if (seq !== routeSeq) return; // the user moved on while this page was loading
  const i = files.indexOf(date);
  const prev = i > 0 ? files[i - 1] : i === -1 ? files.filter((d) => d < date).pop() : null;
  const next = i >= 0 && i < files.length - 1 ? files[i + 1] : i === -1 ? files.find((d) => d > date) : null;
  view.innerHTML = `<div class="datenav">
    ${prev ? `<a class="icon-btn" href="#/weekly/${prev}" aria-label="上一週">‹</a>` : `<span class="icon-btn placeholder" aria-hidden="true"></span>`}
    <div class="datenav-label"><strong>${date ? `${date.slice(0, 4)} 年 ${md(date)}（日）` : "每週回顧"}</strong>${
      date && date !== files[files.length - 1] && files.length ? `<a class="pill link" href="#/weekly/${files[files.length - 1]}">最新一週</a>` : ""
    }</div>
    ${next ? `<a class="icon-btn" href="#/weekly/${next}" aria-label="下一週">›</a>` : `<span class="icon-btn placeholder" aria-hidden="true"></span>`}
  </div>
  <section class="card md" id="sec-weekly">${
    text ? renderMarkdown(text) : `<p class="muted">${date ? "這週沒有每週回顧。" : "還沒有每週回顧（每週日 20:45 後產生）。"}</p>`
  }</section>`;
}

function brushReminder(entries, today) {
  const [last] = brushChanges(entries);
  if (!last) return "";
  const used = daysBetween(last.date, today);
  if (used < BRUSH_DAYS) return "";
  return `<section class="card notice"><p>🪥 電動牙刷刷頭已經用了 ${used} 天，該換了。<a href="#/health/brush">換好記一下</a></p></section>`;
}

const HEALTH_TABS = [
  ["sleep", "😴 睡眠"],
  ["brush", "🪥 牙刷"],
];
const HEALTH_TAB_KEY = "pa-app.health-tab";
let sleepMode = "week";
let sleepRef = null; // a date inside the week or month shown on 睡眠

function healthTab() {
  const sub = location.hash.split("/")[2];
  if (HEALTH_TABS.some(([k]) => k === sub)) {
    try {
      localStorage.setItem(HEALTH_TAB_KEY, sub);
    } catch {}
    return sub;
  }
  try {
    const saved = localStorage.getItem(HEALTH_TAB_KEY);
    if (HEALTH_TABS.some(([k]) => k === saved)) return saved;
  } catch {}
  return "sleep";
}

function healthSwitch(on) {
  return `<div class="segmented stats-switch">${HEALTH_TABS.map(([k, l]) => `<a href="#/health/${k}" class="${on === k ? "on" : ""}">${l}</a>`).join("")}</div>`;
}

async function viewHealth() {
  const seq = routeSeq;
  titleEl.textContent = "健康";
  loading();
  const { entries } = await allLogs();
  const tab = healthTab();
  if (seq !== routeSeq) return; // the user moved on while this page was loading
  if (tab === "sleep") return healthSleep(entries);
  return healthBrush(entries);
}

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const md = (d) => `${parseInt(d.slice(5, 7), 10)}/${parseInt(d.slice(8), 10)}`;
const weekdayOf = (d) => WEEKDAYS[(new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7];
const monthEnd = (m) => resolveRange("month", `${m}-01`)[1];
const shiftMonth = (m, n) => {
  const d = new Date(`${m}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};

const SLEEP_COLOR = { 1: "var(--series-3)", 2: "var(--series-1)", 3: "var(--series-8)", "": "var(--series-7)" };

function healthSleep(entries) {
  const today = todayTaipei();
  if (!sleepRef || sleepRef > today) sleepRef = today;
  const nights = sleepNights(entries);
  const [start, end] = resolveRange(sleepMode, sleepRef);
  const [ps, pe] = previousRange(sleepMode, start, end);
  const cur = sleepSummary(nights, start, end);
  const prev = sleepSummary(nights, ps, pe);
  const isNow = end >= today;
  const title = sleepMode === "week" ? `${md(start)} – ${md(end)}` : `${start.slice(0, 4)} 年 ${parseInt(start.slice(5, 7), 10)} 月`;

  const perNight = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const n = nights.get(d);
    perNight.push({
      label: sleepMode === "week" ? weekdayOf(d) : String(parseInt(d.slice(8), 10)),
      value: n ? n.hours : 0,
      color: SLEEP_COLOR[n ? n.q : ""],
      tip: n
        ? `${md(d)}（${weekdayOf(d)}）${formatDuration(n.hours)}・${n.bed}–${n.wake}${n.q ? `・${sleepQualityLabel(n.q)}` : ""}`
        : `${md(d)}（${weekdayOf(d)}）${d > today ? "還沒到" : "沒有紀錄"}`,
    });
  }

  // Average per week or month, 12 periods up to the one shown.
  const trend = [];
  for (let i = 11; i >= 0; i--) {
    const ref = sleepMode === "week" ? addDays(start, -7 * i) : `${shiftMonth(start.slice(0, 7), -i)}-01`;
    const [a, b] = resolveRange(sleepMode, ref);
    const s = sleepSummary(nights, a, b);
    const label = sleepMode === "week" ? md(a) : `${parseInt(a.slice(5, 7), 10)}月`;
    trend.push({
      label,
      value: s ? s.avg : 0,
      tip: `${sleepMode === "week" ? `${md(a)}–${md(b)}` : `${a.slice(0, 4)} 年 ${label}`}：${s ? `平均 ${formatDuration(s.avg)}（${s.nights} 晚）` : "沒有紀錄"}`,
    });
  }

  const delta = () => {
    if (!cur || !prev) return "";
    const d = Math.round((cur.avg - prev.avg) * 60);
    if (!d) return `<span class="delta">與上${sleepMode === "week" ? "週" : "月"}相同</span>`;
    return `<span class="delta">${d > 0 ? "▲" : "▼"} ${formatDuration(Math.abs(d) / 60)} vs 上${sleepMode === "week" ? "週" : "月"}</span>`;
  };
  const rated = cur ? Object.values(cur.quality).reduce((a, b) => a + b, 0) : 0;
  const unit = sleepMode === "week" ? "週" : "月";

  view.innerHTML = `${healthSwitch("sleep")}
  <div class="segmented" id="sleep-mode">${[["week", "每週"], ["month", "每月"]].map(([k, l]) => `<button type="button" data-mode="${k}" class="${sleepMode === k ? "on" : ""}">${l}</button>`).join("")}</div>
  <div class="datenav">
    <button type="button" class="icon-btn" data-step="-1" aria-label="上一${unit}">‹</button>
    <strong>${title}</strong>
    <button type="button" class="icon-btn" data-step="1" aria-label="下一${unit}" ${isNow ? "disabled" : ""}>›</button>
  </div>
  <div class="tiles">
    <div class="tile"><span>平均睡眠</span><strong>${cur ? formatDuration(cur.avg) : "—"}</strong>${delta()}</div>
    <div class="tile"><span>記錄</span><strong>${cur ? cur.nights : 0}<small> 晚</small></strong></div>
  </div>
  <section class="card"><h2>每晚睡眠</h2>${
    cur
      ? `${barChart(perNight, { avg: cur.avg, label: "每晚睡眠長條圖" })}<div class="legend"><span><i class="avg-key"></i>平均 ${formatDuration(cur.avg)}</span>${
          rated
            ? `${SLEEP_QUALITY.map(([v, l]) => `<span><i style="background:${SLEEP_COLOR[v]}"></i>${l} ${cur.quality[v] || 0}</span>`).join("")}${
                rated < cur.nights ? `<span><i style="background:${SLEEP_COLOR[""]}"></i>沒填狀況 ${cur.nights - rated}</span>` : ""
              }`
            : ""
        }</div>`
      : `<p class="muted">這${unit}沒有睡眠紀錄。記錄睡眠：日誌 → 快速記錄 → 😴 睡眠。</p>`
  }</section>
  <section class="card"><h2>每${unit}平均（最近 12 ${unit === "週" ? "週" : "個月"}）</h2>${barChart(trend, { color: SLEEP_COLOR[""], label: `每${unit}平均睡眠長條圖` })}</section>`;

  document.getElementById("sleep-mode").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-mode]");
    if (!b || b.dataset.mode === sleepMode) return;
    sleepMode = b.dataset.mode;
    healthSleep(entries);
  });
  view.querySelectorAll("[data-step]").forEach((b) =>
    b.addEventListener("click", () => {
      const n = Number(b.dataset.step);
      sleepRef = sleepMode === "week" ? addDays(start, 7 * n) : `${shiftMonth(start.slice(0, 7), n)}-01`;
      healthSleep(entries);
    })
  );
  view.querySelectorAll(".chart-scroll").forEach((el) => (el.scrollLeft = el.scrollWidth));
  bindTips(view);
}

function healthBrush(entries) {
  const today = todayTaipei();
  const changes = brushChanges(entries);
  const last = changes[0];
  const used = last ? daysBetween(last.date, today) : null;
  const left = last ? BRUSH_DAYS - used : null;
  view.innerHTML = `${healthSwitch("brush")}
  <section class="card" id="brush-card">
    <h2>🪥 電動牙刷刷頭</h2>
    ${
      last
        ? `<div class="brush-status ${left <= 0 ? "due" : left <= 14 ? "soon" : ""}">
        <div><span class="muted">上次更換</span><strong>${last.date.slice(0, 4) === today.slice(0, 4) ? zhDate(last.date, false) : zhDate(last.date)}</strong></div>
        <div><span class="muted">已使用</span><strong>${used} 天</strong></div>
        <div><span class="muted">${left > 0 ? "建議再過" : "已超過建議"}</span><strong>${Math.abs(left)} 天</strong></div>
      </div>
      <p class="muted">建議每 ${BRUSH_DAYS} 天換一次・建議更換日 ${zhDate(addDays(last.date, BRUSH_DAYS))}</p>`
        : `<p class="muted">還沒有紀錄。換刷頭那天記一下，之後會算出已經用幾天、什麼時候該換。</p>`
    }
    <form id="brush-form" class="row brush-form" autocomplete="off">
      <label>更換日期<input type="date" name="date" value="${today}" max="${today}" required></label>
      <div class="form-actions"><button type="submit" class="btn primary">記錄更換</button></div>
    </form>
    ${
      changes.length
        ? `<h3 class="sub">更換紀錄</h3><ul class="brush-history">${changes
            .map((e, i) => {
              const prev = changes[i + 1];
              return `<li><span>${zhDate(e.date)}${e.waiting ? " ⏳" : ""}</span><span class="muted">${prev ? `用了 ${daysBetween(prev.date, e.date)} 天` : "第一筆"}</span><button type="button" class="link-btn danger" data-del="${i}">刪除</button></li>`;
            })
            .join("")}</ul>`
        : ""
    }
  </section>`;

  const form = document.getElementById("brush-form");
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const date = form.date.value;
    if (!date || date > today) return toast("日期不能是未來", true);
    if (changes.some((e) => e.date === date)) return toast("這天已經記過了", true);
    const line = buildEntryLine({ time: date === today ? nowTaipei(1) : "12:00", category: "health", hours: null, text: "更換電動牙刷刷頭", tags: [BRUSH_TAG] });
    const btn = form.querySelector("button");
    btn.disabled = true;
    try {
      await writeLog(date, { a: "add", line });
      toast("已記錄更換刷頭");
      viewHealth();
    } catch (e) {
      toast(errorText(e), true);
      btn.disabled = false;
    }
  });
  view.querySelector(".brush-history")?.addEventListener("click", async (ev) => {
    const b = ev.target.closest("[data-del]");
    if (!b) return;
    const e = changes[Number(b.dataset.del)];
    if (!confirm(`刪除 ${zhDate(e.date)} 的更換紀錄？`)) return;
    try {
      await writeLog(e.date, { a: "replace", old: e.line, line: null });
      toast("已刪除");
      viewHealth();
    } catch (err) {
      toast(errorText(err), true);
    }
  });
}

async function viewDoms(date) {
  const seq = routeSeq;
  date = date || todayTaipei();
  titleEl.textContent = "肌肉痠痛";
  loading();
  const [month, all, closed] = await Promise.all([getMonth(date.slice(0, 7)), allLogs(), closedProjects()]);
  const day = month.days.get(date);
  const existing = day ? day.entries.find((e) => e.tags.includes("doms")) : null;
  const levels = existing ? domsOf(existing) : {};
  const gym = all.entries
    .filter((e) => e.category === "exercise" && e.tags.includes("gym") && e.date <= date)
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time))[0];
  const history = all.entries
    .filter((e) => e.tags.includes("doms") && e.date !== date)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 14);
  const md = (d) => d.slice(5).replace("-", "/");
  const sinceGym = gym ? daysBetween(gym.date, date) : null;

  const render = () => {
    view.querySelectorAll("polygon.m").forEach((p) => (p.className.baseVal = `m lv${levels[p.dataset.m] || 0}`));
    const side = domsSide();
    const n = { front: 0, back: 0 };
    for (const k of Object.keys(levels)) n[FRONT_KEYS.has(k) ? "front" : "back"]++;
    view.querySelectorAll("#doms-sides button").forEach((b) => {
      b.classList.toggle("on", b.dataset.side === side);
      b.textContent = `${b.dataset.side === "front" ? "正面" : "背面"}${n[b.dataset.side] ? `（${n[b.dataset.side]}）` : ""}`;
    });
    view.querySelectorAll(".body-map").forEach((f) => (f.hidden = f.dataset.side !== side));
    document.getElementById("doms-side-hint").textContent =
      side === "front" ? "正面像照鏡子：圖的左邊是你的右側" : "背面：圖的左邊就是你的左側";
    const text = domsText(levels);
    document.getElementById("doms-list").innerHTML = text
      ? MUSCLES.filter(([k]) => levels[k])
          .map(([k, l]) => `<button type="button" class="chip doms-chip lv${levels[k]}" data-m="${k}">${l}・${DOMS_LEVELS[levels[k] - 1][1]}</button>`)
          .join("")
      : `<span class="muted">點圖上的肌肉：點一下「輕」，再點「中」、「重」，第四下取消。</span>`;
  };

  if (seq !== routeSeq) return; // the user moved on while this page was loading
  view.innerHTML = `${dateNav(date, "doms")}
  <section class="card doms-card">
    <div class="segmented" id="doms-sides"><button type="button" data-side="front">正面</button><button type="button" data-side="back">背面</button></div>
    <p class="muted hint doms-side" id="doms-side-hint"></p>
    <div class="body-maps">${muscleSvg(FRONT, levels, "正面", "front", domsSide() !== "front")}${muscleSvg(BACK, levels, "背面", "back", domsSide() !== "back")}</div>
    <div class="doms-legend">${DOMS_LEVELS.map(([v, l]) => `<span><i class="lv${v}"></i>${l}</span>`).join("")}</div>
    <div class="chips" id="doms-list"></div>
    <div class="form-actions">
      ${existing ? `<button type="button" class="btn ghost danger" id="doms-clear">刪除這天的紀錄</button>` : ""}
      <button type="button" class="btn primary" id="doms-save">儲存</button>
    </div>
    <p class="muted doms-gym">${existing ? "這天已記錄・" : ""}${
      gym ? (sinceGym === 0 ? `今天有重訓（${esc(gym.plain)}）` : `距上次重訓 ${sinceGym} 天（${md(gym.date)} ${esc(gym.plain)}）`) : "還沒有重訓紀錄（日誌 → 快速記錄 → 🏃 運動 → 重訓）"
    }</p>
  </section>
  ${
    history.length
      ? `<section class="card"><h2>最近的痠痛紀錄</h2><ul class="doms-history">${history
          .map((e) => `<li><a href="#/doms/${e.date}">${md(e.date)}</a> ${esc(domsText(domsOf(e)))}</li>`)
          .join("")}</ul></section>`
      : ""
  }`;
  render();

  const bump = (k) => {
    levels[k] = ((levels[k] || 0) + 1) % 4;
    if (!levels[k]) delete levels[k];
    render();
  };
  view.querySelector(".body-maps").addEventListener("click", (ev) => {
    const p = ev.target.closest("polygon.m");
    if (p) bump(p.dataset.m);
  });
  const setSide = (side) => {
    try {
      localStorage.setItem(DOMS_SIDE_KEY, side);
    } catch {}
    render();
  };
  document.getElementById("doms-sides").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-side]");
    if (b) setSide(b.dataset.side);
  });
  // Swipe sideways on the map to turn the body around.
  let touchX = null;
  const maps = view.querySelector(".body-maps");
  maps.addEventListener("touchstart", (ev) => (touchX = ev.touches[0].clientX), { passive: true });
  maps.addEventListener("touchend", (ev) => {
    if (touchX === null) return;
    const dx = ev.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(dx) > 60) setSide(domsSide() === "front" ? "back" : "front");
  });
  document.getElementById("doms-list").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-m]");
    if (b) bump(b.dataset.m);
  });
  const finish = async (btn, change, done) => {
    btn.disabled = true;
    try {
      await writeLog(date, change);
      toast(done);
      viewDoms(date);
    } catch (e) {
      toast(errorText(e), true);
      btn.disabled = false;
    }
  };
  document.getElementById("doms-save").addEventListener("click", (ev) => {
    const text = domsText(levels);
    if (!text) {
      if (existing) return finish(ev.target, { a: "replace", old: existing.line, line: null }, "已清除這天的痠痛紀錄");
      return toast("還沒有選肌肉", true);
    }
    const line = buildEntryLine({
      time: existing ? existing.time : nowTaipei(1),
      category: "health",
      text: `肌肉痠痛：${text}`,
      tags: ["doms"],
      metrics: MUSCLES.filter(([k]) => levels[k]).map(([k]) => [`doms_${k}`, levels[k]]),
    });
    finish(ev.target, existing ? { a: "replace", old: existing.line, line } : { a: "add", line }, "痠痛已記錄");
  });
  document.getElementById("doms-clear")?.addEventListener("click", (ev) => {
    if (confirm("刪除這天的痠痛紀錄？")) finish(ev.target, { a: "replace", old: existing.line, line: null }, "已刪除");
  });
}

// ---------- repairs ----------

async function allRepairs() {
  if (!cache.repairs) {
    cache.repairs = remoteList("field/repairs").then(async (names) => {
      const paths = [
        ...new Set([...names.filter((n) => /^\d{4}-\d{2}\.md$/.test(n)).map((n) => `field/repairs/${n}`), ...outbox.waitingPaths("field/repairs/")]),
      ];
      const texts = await Promise.all(paths.map(async (p) => outbox.overlay(p, await remoteText(p))));
      const waiting = new Set(outbox.waitingRepairs());
      return texts
        .flatMap((t) => parseRepairs(t || ""))
        .map((x) => ({ ...x, waiting: waiting.has(`${x.date}|${x.customer}|${x.machine}`) }))
        .sort((a, b) => b.date.localeCompare(a.date));
    });
  }
  return cache.repairs;
}

let repairQuery = "";
const REPAIR_ORDER_KEY = "pa-app.repair-order";
function repairOrder() {
  try {
    return localStorage.getItem(REPAIR_ORDER_KEY) || "old";
  } catch {
    return "old";
  }
}

// One checklist row: a tick box, then a text box. Typing ticks the box.
function checkRow(name, label, value = "", placeholder = "") {
  return `<li class="check-row">
    <input type="checkbox" class="check-box" ${value ? "checked" : ""} aria-label="${esc(label)}">
    ${label ? `<span class="check-label">${esc(label)}</span>` : ""}
    <input type="text" name="${name}" value="${esc(value)}" placeholder="${esc(placeholder)}" list="dl-${name}">
  </li>`;
}

// The repair form. With rec it is the edit form for that record.
function repairFormHtml(date, rec = null, log = null) {
  const r = rec || {};
  const rows = (name, ph) => {
    const vals = String(r[name] || "").split("；").map((v) => v.trim()).filter(Boolean);
    return (vals.length ? vals : [""]).map((v, i) => checkRow(name, "", v, i ? "" : ph)).join("");
  };
  const v = (k) => esc(r[k] || "");
  return `<form class="repair-form" ${rec ? "" : 'id="repair-form"'} autocomplete="off">
    <label>日期<input type="date" name="date" required value="${esc(date)}"></label>
    <h3 class="form-sub">對象</h3>
    <ul class="checklist">
      ${checkRow("direct", "直接客戶", r.direct || "", "例如 屏東傑生工業")}
      ${checkRow("client", "客戶", r.client || (rec && !r.direct ? r.customer : "") || "", "例如 田豐")}
      ${checkRow("owner", "業主", r.owner || "", "例如 奕郝")}
    </ul>
    <h3 class="form-sub">機台與維修</h3>
    <ul class="checklist">
      ${checkRow("machine", "機台名稱", r.machine || "", "例如 打包機")}
    </ul>
    <p class="check-group">故障原因</p>
    <ul class="checklist" data-list="cause">${rows("cause", "例如 PLC 輸出點損壞")}</ul>
    <button type="button" class="btn small" data-add="cause">＋ 再加一項原因</button>
    <p class="check-group">維修內容</p>
    <ul class="checklist" data-list="fix">${rows("fix", "例如 更換 PLC FBs-24MAR2-AC")}</ul>
    <button type="button" class="btn small" data-add="fix">＋ 再加一項維修內容</button>
    <details class="more" ${rec ? "open" : ""}>
      <summary>更多欄位（地點、年份、零件、雲端資料夾、工時）</summary>
      <label>地點<input type="text" name="place" list="dl-place" value="${v("place")}" placeholder="例如 南投市南崗工業區"></label>
      <label>年份<input type="text" name="year" value="${v("year")}" placeholder="西元年，例如 2014、未知"></label>
      <label>製造（機台／電控）<input type="text" name="build" value="${v("build")}" placeholder="例如 機台 田豐；電控 中信"></label>
      <label>故障現象<input type="text" name="symptom" value="${v("symptom")}"></label>
      <label>更換零件（用「；」分開）<input type="text" name="parts" value="${v("parts")}" placeholder="例如 FBs-24MAR2-AC；CU-11 380V"></label>
      <label>雲端資料夾連結<input type="url" name="folder" inputmode="url" value="${v("folder")}" placeholder="https://drive.google.com/drive/folders/…"></label>
      <p class="muted hint">${
        log ? "工時（這筆維修的日誌會跟著更新：時間、內容、資料夾）" : rec ? "工時（找不到對應的日誌；填了會新增一筆）" : "工時（填了才會同時記一筆日誌）"
      }</p>
      <div class="row">
        <label>開始<input type="time" name="start" value="${log ? esc(log.time) : ""}"></label>
        <label>結束<input type="time" name="end" value="${log ? esc(endTime(log.time, log.hours) || "") : ""}"></label>
      </div>
    </details>
    ${rec ? "" : ["direct", "client", "owner", "machine", "place"].map((k) => `<datalist id="dl-${k}"></datalist>`).join("")}
    <div class="form-actions">
      ${rec ? '<button type="button" class="btn" data-cancel>取消</button>' : ""}
      <button type="submit" class="btn primary">${rec ? "儲存修改" : "儲存維修紀錄"}</button>
    </div>
  </form>`;
}

function repairCard(x, i) {
  const who = [
    x.direct && `直接客戶 ${x.direct}`,
    x.client && `客戶 ${x.client}`,
    x.owner && `業主 ${x.owner}`,
  ].filter(Boolean);
  const sub = [x.place && `📍 ${x.place}`, x.year, x.build].filter(Boolean);
  const list = (v) => `<ul class="bullets">${String(v).split("；").filter(Boolean).map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`;
  return `<section class="card repair" data-i="${i}">
    <div class="card-head"><h2>${x.waiting ? `<span class="waiting" title="還沒上傳">⏳</span> ` : ""}${esc(x.customer)}・${esc(x.machine)}</h2><span class="muted">${esc(x.date)}</span></div>
    ${who.length ? `<p class="repair-who">${esc(who.join("・"))}</p>` : ""}
    ${sub.length ? `<p class="muted repair-sub">${esc(sub.join("・"))}</p>` : ""}
    <dl class="kv repair-kv">${REPAIR_FIELDS.filter(([k]) => ["symptom", "cause", "fix", "parts"].includes(k) && x[k])
      .map(([k, l]) => `<dt>${l}</dt><dd>${["cause", "fix"].includes(k) ? list(x[k]) : esc(x[k])}</dd>`)
      .join("")}</dl>
    <div class="repair-actions">
      ${/^https:\/\//.test(x.folder || "") ? `<a class="btn small" href="${esc(x.folder)}" target="_blank" rel="noopener">📁 打開雲端資料夾</a>` : ""}
      ${x.waiting ? "" : `<button type="button" class="btn small" data-edit="${i}">✏️ 修改</button>`}
    </div>
  </section>`;
}

async function viewRepairs(openDate) {
  const seq = routeSeq;
  titleEl.textContent = "維修紀錄";
  loading();
  const list = await allRepairs();
  let hits = [];
  const render = () => {
    const q = repairQuery.trim().toLowerCase();
    hits = (q ? list.filter((x) => REPAIR_FIELDS.map(([k]) => x[k]).concat(x.customer, x.machine, x.date).join(" ").toLowerCase().includes(q)) : list.slice()).sort((a, b) =>
      repairOrder() === "old" ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)
    );
    document.querySelectorAll("#repair-order button").forEach((btn) => btn.classList.toggle("on", btn.dataset.order === repairOrder()));
    document.getElementById("repair-list").innerHTML = hits.length
      ? hits.map((x, i) => repairCard(x, i)).join("")
      : `<section class="card"><p class="muted">${q ? "找不到符合的維修紀錄。" : "還沒有維修紀錄，按上面的「＋ 新增維修紀錄」。"}</p></section>`;
  };
  if (seq !== routeSeq) return; // the user moved on while this page was loading
  view.innerHTML = `<section class="card">
    <details id="repair-new" ${openDate ? "open" : ""}>
      <summary class="new-summary">＋ 新增維修紀錄</summary>
      ${repairFormHtml(openDate || todayTaipei())}
    </details>
  </section>
  <label class="search">搜尋（客戶、業主、地點、機台、零件…）<input type="search" id="repair-q" value="${esc(repairQuery)}" placeholder="例如 田豐、奕郝、FBs"></label>
  <div class="list-head"><p class="muted range-label">共 ${list.length} 筆</p>
    <div class="segmented" id="repair-order"><button type="button" data-order="old">舊→新</button><button type="button" data-order="new">新→舊</button></div>
  </div>
  <div id="repair-list"></div>`;
  render();
  document.getElementById("repair-order").addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-order]");
    if (!btn) return;
    try {
      localStorage.setItem(REPAIR_ORDER_KEY, btn.dataset.order);
    } catch {}
    render();
  });
  document.getElementById("repair-q").addEventListener("input", (ev) => {
    repairQuery = ev.target.value;
    render();
  });

  for (const k of ["direct", "client", "owner", "machine", "place"]) {
    const vals = [...new Set(list.map((x) => (k === "machine" ? x.machine : x[k])).filter(Boolean))];
    document.getElementById(`dl-${k}`).innerHTML = vals.map((v) => `<option value="${esc(v)}">`).join("");
  }
  const after = () => {
    repairQuery = "";
    location.hash = "#/repairs";
    if (!openDate) viewRepairs();
  };
  wireRepairForm(document.getElementById("repair-form"), null, after);

  document.getElementById("repair-list").addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-edit]");
    if (!btn) return;
    const x = hits[+btn.dataset.edit];
    const card = btn.closest(".card");
    btn.disabled = true;
    // The work log entry written for this repair, so its time can be edited too.
    let log = null;
    try {
      const day = (await getMonth(x.date.slice(0, 7))).days.get(x.date);
      log = repairLogEntry(day ? day.entries : [], x);
    } catch {
      // Without the log the record can still be edited; times then add a new entry.
    }
    card.classList.add("editing");
    card.innerHTML = `<div class="card-head"><h2>✏️ 修改維修紀錄</h2><span class="muted">${esc(x.date)}</span></div>${repairFormHtml(x.date, x, log)}`;
    const f = card.querySelector("form");
    f.querySelector("[data-cancel]").addEventListener("click", render);
    wireRepairForm(f, x, () => viewRepairs(), log);
    card.scrollIntoView({ block: "start", behavior: "smooth" });
  });
}

// The day's work entry that logs this repair: the one linking the same Drive
// folder, else the only #repair entry tagged with its client (and owner)
// that names the machine. Null when it is not clear which one it is.
function repairLogEntry(entries, x) {
  const reps = entries.filter((e) => e.category === "work" && e.tags.includes("repair"));
  if (x.folder) {
    const byFolder = reps.filter((e) => e.text.includes(x.folder));
    if (byFolder.length === 1) return byFolder[0];
  }
  const want = [x.customer, x.owner].filter(Boolean).map((t) => normalizeTag(t).toLowerCase());
  const hits = reps.filter((e) => want.every((t) => e.tags.includes(t)) && e.text.includes(x.machine));
  return hits.length === 1 ? hits[0] : null;
}

// What a repair's work log entry says, e.g.
//   志鋼TPCE-120維修（田豐）：更換PLC https://drive… #田豐 #志鋼 #repair
function repairLogText(r) {
  const who = r.owner ? `${r.owner}${r.machine}維修（${r.customer}）` : `${r.customer}${r.machine}維修`;
  return `${who}：${r.fix}${r.folder ? " " + r.folder : ""}`;
}
function repairLogTags(r) {
  return [...new Set([r.customer, r.owner].filter(Boolean).map(normalizeTag)), "repair"];
}

// Checklist behaviour and saving for a new (old = null) or edited repair.
function wireRepairForm(f, old, done, log = null) {
  f.addEventListener("input", (ev) => {
    const row = ev.target.closest(".check-row");
    if (row && ev.target.type === "text") row.querySelector(".check-box").checked = ev.target.value.trim() !== "";
  });
  f.addEventListener("click", (ev) => {
    const add = ev.target.closest("[data-add]");
    if (!add) return;
    const ul = f.querySelector(`[data-list="${add.dataset.add}"]`);
    ul.insertAdjacentHTML("beforeend", checkRow(add.dataset.add));
    ul.lastElementChild.querySelector("input[type=text]").focus();
  });
  // Values of the ticked rows with this name.
  const ticked = (name) =>
    [...f.querySelectorAll(`.check-row input[name="${name}"]`)]
      .filter((i) => i.closest(".check-row").querySelector(".check-box").checked)
      .map((i) => i.value.trim())
      .filter(Boolean);
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const date = f.date.value;
    const [direct] = ticked("direct");
    const [client] = ticked("client");
    const [owner] = ticked("owner");
    const [machine] = ticked("machine");
    const cause = ticked("cause");
    const fix = ticked("fix");
    if (!date) return toast("請填日期", true);
    if (!direct && !client) return toast("請勾選「直接客戶」或「客戶」並填名稱", true);
    if (!machine) return toast("請勾選並填「機台名稱」", true);
    if (!fix.length) return toast("請至少填一項「維修內容」", true);
    const folder = f.folder.value.trim();
    if (folder && !/^https:\/\//.test(folder)) return toast("雲端連結要以 https:// 開頭", true);
    const rec = {
      date,
      customer: direct || client,
      machine,
      direct: direct || "",
      client: client || "",
      owner: owner || "",
      place: f.place.value.trim(),
      year: f.year.value.trim(),
      build: f.build.value.trim(),
      symptom: f.symptom.value.trim(),
      cause: cause.join("；"),
      fix: fix.join("；"),
      parts: f.parts.value.trim(),
      folder,
    };
    let logLine = null;
    const timed = f.start.value && f.end.value;
    if (timed && !minutesBetween(f.start.value, f.end.value)) return toast("開始和結束時間不能一樣", true);
    // Edited repair with its log entry found: keep the entry's text, change
    // only its time and length, and move it along when the date moves.
    let logEdit = null;
    if (old && log) {
      const hours = timed ? minutesBetween(f.start.value, f.end.value) / 60 : log.hours;
      const time = timed ? f.start.value : log.time;
      // When what the log line says (who, machine, repair, folder) changed,
      // write its text again; other tags and metrics on the line are kept.
      const textChanged = ["customer", "owner", "machine", "fix", "folder"].some((k) => (old[k] || "") !== (rec[k] || ""));
      let line = log.line;
      if (textChanged) {
        const dropped = new Set([old.customer, old.owner, "repair"].filter(Boolean).map((t) => normalizeTag(t).toLowerCase()));
        const extra = log.tags.filter((t) => !dropped.has(t));
        line = buildEntryLine({
          time,
          category: log.category,
          hours,
          text: repairLogText(rec),
          tags: [...new Set([...repairLogTags(rec), ...extra])],
          metrics: Object.entries(log.metrics),
        });
      } else if (timed) {
        line = `- ${time} · ${log.category} · ${formatDuration(hours)} · ${log.text}`;
      }
      if (date !== old.date) logEdit = [{ date: old.date, a: "replace", old: log.line, line: null }, { date, a: "add", line }];
      else if (line !== log.line) logEdit = [{ date, a: "replace", old: log.line, line }];
    }
    if ((!old || !log) && timed) {
      const mins = minutesBetween(f.start.value, f.end.value);
      logLine = buildEntryLine({ time: f.start.value, category: "work", hours: mins / 60, text: repairLogText(rec), tags: repairLogTags(rec) });
    }
    const btn = f.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      if (!old) {
        await save({ kind: "repair", date, rec });
        if (logLine) await writeLog(date, { a: "add", line: logLine });
        toast(logLine ? "維修紀錄和日誌都已儲存" : "維修紀錄已儲存");
      } else {
        const key = { date: old.date, customer: old.customer, machine: old.machine };
        if (repairPath(old.date) === repairPath(date)) {
          await save({ kind: "repair", date, rec, old: key });
        } else {
          await save({ kind: "repair", date: old.date, rec: null, old: key });
          await save({ kind: "repair", date, rec });
        }
        for (const c of logEdit || []) await writeLog(c.date, c);
        if (logLine) await writeLog(date, { a: "add", line: logLine });
        toast(logEdit || logLine ? "維修紀錄和日誌都已修改" : "維修紀錄已修改");
      }
      done();
    } catch (e) {
      toast(errorText(e), true);
      btn.disabled = false;
    }
  });
}

// ---------- stats ----------

let statsRange = { kind: "week", from: null, to: null };

function statsSwitch(on) {
  return `<div class="segmented stats-switch">
    <a href="#/stats" class="${on === "stats" ? "on" : ""}">時間統計</a>
    <a href="#/projects" class="${on === "projects" ? "on" : ""}">🏗️ 專案工時</a>
  </div>`;
}

let projectRange = "all";

async function viewProjects() {
  const seq = routeSeq;
  titleEl.textContent = "專案工時";
  loading();
  const [{ entries }, estText, closed] = await Promise.all([allLogs(), getText(ESTIMATE_PATH).catch(() => null), closedProjects()]);
  const estimates = parseEstimates(outbox.overlay(ESTIMATE_PATH, estText));
  const today = todayTaipei();
  const [start, end] = projectRange === "all" ? ["0000-01-01", "9999-12-31"] : resolveRange(projectRange, today);
  const s = projectSummary(entries, start, end, PHASES);
  // Open projects first; closed ones keep their hours but move to the end.
  s.list.sort((a, b) => closed.has(a.name) - closed.has(b.name));
  const ranges = [["month", "本月"], ["year", "今年"], ["all", "全部"]];
  const phaseLabel = Object.fromEntries(PHASES);
  const md = (d) => d.slice(5).replace("-", "/");
  if (seq !== routeSeq) return; // the user moved on while this page was loading
  view.innerHTML = `${statsSwitch("projects")}
  <div class="segmented">${ranges.map(([k, l]) => `<button class="${projectRange === k ? "on" : ""}" data-prange="${k}">${l}</button>`).join("")}</div>
  <p class="range-label muted">專案共 ${fmtH(s.total)}（${PHASE_GROUPS.map(([g, gl]) => `${gl} ${fmtH(
    s.list.reduce((a, p) => a + Object.entries(p.phases).filter(([k]) => PHASE_GROUP[k] === g).reduce((b, [, h]) => b + h, 0), 0)
  )}`).join("・")}）・${s.list.length} 個專案（維修不算在內）</p>
  ${
    s.list.length
      ? s.list
          .map((p) => {
            const rows = PHASES.filter(([k]) => p.phases[k]);
            const phaseRow = (k, l) => {
          const list = p.entries.filter((e) => e.phase === k);
          // 細項: entries with the same text added up, largest first.
          const items = Object.values(
            list.reduce((acc, e) => {
              const key = e.plain.replace(/\s+/g, "");
              (acc[key] = acc[key] || { text: e.plain, h: 0, n: 0, entries: [] }).h += e.hours;
              acc[key].n++;
              acc[key].entries.push(e);
              return acc;
            }, {})
          ).sort((x, y) => y.h - x.h);
          return `<details class="phase-detail" data-key="${esc(p.name)}|${k}"><summary class="phase-row"><span class="phase-name">${l}</span>
          <span class="phase-bar"><i style="width:${Math.max(3, (p.phases[k] / p.hours) * 100)}%"></i></span>
          <span class="phase-h">${fmtH(p.phases[k])}<small>${Math.round((p.phases[k] / p.hours) * 100)}%</small></span></summary>
          ${CREW_PHASES.includes(k) ? `<p class="crew-total">👥 人工時 ${fmtH(p.personPhases[k])}</p>` : ""}
          <div class="phase-body">
            <p class="phase-sub">細項</p>
            <ul class="phase-items">${items
              .map(
                (it) => `<li><details class="item-detail" data-key="${esc(p.name)}|${k}|${esc(it.text)}"><summary><span>${esc(it.text)}${it.n > 1 ? `<small>×${it.n}</small>` : ""}</span><span>${fmtH(it.h)}</span></summary>
              <div class="phase-entries-wrap">
                <p class="phase-sub">明細（${it.entries.length} 筆）</p>
                <ul class="phase-entries">${it.entries
                  .map(
                    (e) => `<li><a href="#/log/${e.date}">${md(e.date)}</a> ${formatDuration(e.hours)}${
                      CREW_PHASES.includes(k) && crewOf(e) > 1 ? `<small class="crew-calc"> × ${crewOf(e)} 人 = ${formatDuration(e.hours * crewOf(e))}</small>` : ""
                    }<br><span class="muted">${e.time}${endTime(e.time, e.hours) ? `–${endTime(e.time, e.hours)}` : ""}</span>${
                      CREW_PHASES.includes(k)
                        ? `<div class="crew-pick" data-line="${esc(e.line)}" data-date="${e.date}">${[1, 2, 3]
                            .map((n) => `<button type="button" class="chip small-chip ${crewOf(e) === n ? "on" : ""}" data-crew="${n}">${n} 人</button>`)
                            .join("")}</div>`
                        : ""
                    }</li>`
                  )
                  .join("")}</ul>
              </div></details></li>`
              )
              .join("")}</ul>
          </div></details>`;
            };
            return `<section class="card project">
      <div class="card-head"><h2>${esc(p.name)}${closed.has(p.name) ? `<span class="pill closed">已結案 ${md(closed.get(p.name))}</span>` : ""}</h2><strong class="project-total">${fmtH(p.hours)}</strong></div>
      ${estimateBlock(p.name, estimates.get(p.name))}
      <div class="project-meta"><p class="muted project-span">${p.first === p.last ? md(p.first) : `${md(p.first)} – ${md(p.last)}`}・${p.entries.length} 筆${
        p.personHours - p.hours > 0.01 ? `・👥 人工時 ${fmtH(p.personHours)}` : ""
      }</p>${
        closed.has(p.name)
          ? `<button type="button" class="btn small" data-project-status="${esc(p.name)}" data-open="1">↩️ 重新開啟</button>`
          : `<button type="button" class="btn small" data-project-status="${esc(p.name)}">🏁 結案</button>`
      }</div>
      <p class="group-split">${PHASE_GROUPS.map(([g, gl]) => `${gl} <strong>${fmtH(rows.filter(([k]) => PHASE_GROUP[k] === g).reduce((a, [k]) => a + p.phases[k], 0))}</strong>`).join("・")}</p>
      ${PHASE_GROUPS.map(([g, gl]) => {
        const gRows = rows.filter(([k]) => PHASE_GROUP[k] === g);
        if (!gRows.length) return "";
        const gh = gRows.reduce((a, [k]) => a + p.phases[k], 0);
        const gp = gRows.reduce((a, [k]) => a + (p.personPhases[k] || 0), 0);
        return `<div class="phase-group"><div class="phase-group-head"><span>${gl}</span><strong>${fmtH(gh)}${
          gp - gh > 0.01 ? `<small>・👥 人工時 ${fmtH(gp)}</small>` : ""
        }</strong></div>
      <div class="phase-bars">${gRows.map(([k, l]) => phaseRow(k, l)).join("")}</div></div>`;
      }).join("")}
      <p class="muted hint">點工作項目看細項，再點細項看明細</p>
      <details class="project-entries"><summary>明細</summary><ul>${p.entries
        .map((e) => `<li><a href="#/log/${e.date}">${md(e.date)}</a> ${e.time}・${esc(phaseLabel[e.phase])}・${formatDuration(e.hours)}<br><span class="muted">${esc(e.plain)}</span></li>`)
        .join("")}</ul></details>
    </section>`;
          })
          .join("")
      : `<section class="card"><p class="muted">這段期間還沒有標上專案的工作紀錄。</p></section>`
  }
  ${
    s.untrackedCount
      ? `<section class="card project untracked">
      <div class="card-head"><h2>未歸類的工作</h2><strong class="project-total">${fmtH(s.untracked)}</strong></div>
      <p class="muted project-span">${s.untrackedCount} 筆沒有標專案，不算在上面的專案裡。點日期到日誌編輯，填「專案」並選工作項目即可歸類。</p>
      <ul class="untracked-list">${s.untrackedEntries
        .map((e) => `<li><a href="#/log/${e.date}">${md(e.date)}</a> ${e.time}・${formatDuration(e.hours)}<br><span>${esc(e.plain)}</span></li>`)
        .join("")}</ul>
    </section>`
      : ""
  }`;
  view.querySelector(".segmented:not(.stats-switch)").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-prange]");
    if (!b) return;
    projectRange = b.dataset.prange;
    viewProjects();
  });
  // Crew size on site entries: rewrite the entry's [crew=N].
  // Attached to this render's cards only, so handlers never pile up on the shared view.
  const onCrew = async (ev) => {
    const b = ev.target.closest(".crew-pick [data-crew]");
    if (!b || b.classList.contains("on")) return;
    const box = b.closest(".crew-pick");
    const old = box.dataset.line;
    const open = [...view.querySelectorAll("details[open]")].map((d) => d.dataset.key).filter(Boolean);
    box.querySelectorAll("button").forEach((x) => (x.disabled = true));
    try {
      await writeLog(box.dataset.date, { a: "replace", old, line: withCrew(old, Number(b.dataset.crew)) });
      toast(`已設為 ${b.dataset.crew} 人`);
      await viewProjects();
      for (const key of open) view.querySelector(`details[data-key="${CSS.escape(key)}"]`)?.setAttribute("open", "");
    } catch (e) {
      toast(errorText(e), true);
      box.querySelectorAll("button").forEach((x) => (x.disabled = false));
    }
  };
  view.querySelectorAll(".project").forEach((card) => card.addEventListener("click", onCrew));

  // Close a project (it leaves the log form's suggestions) or open it again.
  view.querySelectorAll("[data-project-status]").forEach((b) =>
    b.addEventListener("click", async () => {
      const project = b.dataset.projectStatus;
      const reopen = !!b.dataset.open;
      const ask = reopen
        ? `重新開啟「${project}」？它會再出現在日誌的專案建議裡。`
        : `把「${project}」結案？工時都會保留，只是日誌不再建議這個專案。`;
      if (!confirm(ask)) return;
      b.disabled = true;
      try {
        await save({ kind: "status", project, date: reopen ? null : todayTaipei() });
        toast(reopen ? `${project} 已重新開啟` : `${project} 已結案`);
        await viewProjects();
      } catch (e) {
        toast(errorText(e), true);
        b.disabled = false;
      }
    })
  );

  // Hand-entered hours: open the form, add an input, delete one.
  view.querySelectorAll(".estimate").forEach((box) => {
    const project = box.dataset.project;
    box.querySelector("[data-est-edit]").addEventListener("click", () => {
      const f = box.querySelector("form");
      f.hidden = !f.hidden;
      if (!f.hidden) f.querySelector("input").focus();
    });
    box.querySelector("form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      const hours = Object.fromEntries(ESTIMATE_FIELDS.map(([k]) => [k, parseFloat(f[k].value) || 0]));
      const line = inputLine(project, `${todayTaipei()} ${nowTaipei(1)}`, hours);
      if (!line) return toast("請至少填一欄", true);
      const btn = f.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        await save({ kind: "estimate", project, a: "add", line });
        toast("實際工時已加入");
        await viewProjects();
      } catch (e) {
        toast(errorText(e), true);
        btn.disabled = false;
      }
    });
    box.querySelector(".est-inputs-list")?.addEventListener("click", async (ev) => {
      const b = ev.target.closest("[data-est-del]");
      if (!b) return;
      if (!confirm("刪除這筆實際工時？")) return;
      b.disabled = true;
      try {
        await save({ kind: "estimate", project, a: "delete", line: b.dataset.estDel });
        toast("已刪除");
        await viewProjects();
      } catch (e) {
        toast(errorText(e), true);
        b.disabled = false;
      }
    });
  });
}

// Hours entered by hand at the top of a project card: totals, then every
// input in the order it was entered.
function estimateBlock(name, list) {
  list = list || [];
  const sum = sumInputs(list);
  const total = estimateTotal(sum);
  const when = (at) => (at ? `${Number(at.slice(5, 7))}/${Number(at.slice(8, 10))} ${at.slice(11)}` : "之前輸入");
  const parts = (h) =>
    ESTIMATE_FIELDS.filter(([k]) => h[k])
      .map(([k, l]) => `${l} ${formatDuration(h[k])}`)
      .join("・");
  return `<div class="estimate" data-project="${esc(name)}">
    <div class="est-head"><span>🕒 實際工時${total ? ` <strong>${formatDuration(total)}</strong>` : ""}</span><button type="button" class="link-btn" data-est-edit>＋ 輸入</button></div>
    ${total ? `<table class="est-table"><tbody>${ESTIMATE_FIELDS.map(([k, l]) => `<tr><th>${l}</th><td>${sum[k] ? formatDuration(sum[k]) : "—"}</td></tr>`).join("")}<tr class="est-total"><th>總工時</th><td>${formatDuration(total)}</td></tr></tbody></table>` : ""}
    <form class="est-form" hidden autocomplete="off">
      <div class="est-inputs">${ESTIMATE_FIELDS.map(
        ([k, l]) => `<label>${l}（h）<input type="number" name="${k}" min="0" step="0.5" inputmode="decimal"></label>`
      ).join("")}</div>
      <div class="form-actions"><button type="submit" class="btn small primary">加入</button></div>
    </form>
    ${
      list.length
        ? `<p class="phase-sub">輸入紀錄（${list.length} 筆）</p><ul class="est-inputs-list">${list
            .map(
              (r) => `<li><span class="est-when">${when(r.at)}</span><span class="est-parts">${parts(r.hours)}<small> ＝ ${formatDuration(estimateTotal(r.hours))}</small></span><button type="button" class="link-btn danger" data-est-del="${esc(r.line)}">刪除</button></li>`
            )
            .join("")}</ul>`
        : ""
    }
  </div>`;
}

async function viewStats() {
  const seq = routeSeq;
  titleEl.textContent = "統計";
  loading();
  const { days, entries } = await allLogs();
  const today = todayTaipei();
  const [start, end] = resolveRange(statsRange.kind, today, statsRange.from, statsRange.to);
  const s = summarize(days, entries, start, end, today);
  let prev = null;
  if (statsRange.kind !== "all") {
    const [ps, pe] = previousRange(statsRange.kind, start, end);
    prev = summarize(days, entries, ps, pe, today);
  }
  const ranges = [
    ["week", "本週"],
    ["month", "本月"],
    ["year", "今年"],
    ["all", "全部"],
    ["custom", "自訂"],
  ];
  const label = start === "0000-01-01" ? "全部紀錄" : `${zhDate(start, false)} – ${zhDate(end, false)}`;
  const delta = (cur, before, unit = "") => {
    if (!prev || before === 0) return "";
    const d = cur - before;
    if (Math.abs(d) < 0.05) return `<span class="delta">與上期相同</span>`;
    return `<span class="delta">${d > 0 ? "▲" : "▼"} ${Math.abs(Math.round(d * 10) / 10)}${unit} vs 上期</span>`;
  };
  const c = s.commitments;

  if (seq !== routeSeq) return; // the user moved on while this page was loading
  view.innerHTML = `${statsSwitch("stats")}
  <div class="segmented" role="tablist">${ranges
    .map(([k, l]) => `<button class="${statsRange.kind === k ? "on" : ""}" data-range="${k}">${l}</button>`)
    .join("")}</div>
  <div class="row custom-range" ${statsRange.kind === "custom" ? "" : "hidden"}>
    <label>從<input type="date" id="from" value="${statsRange.from || addDays(today, -29)}"></label>
    <label>到<input type="date" id="to" value="${statsRange.to || today}"></label>
  </div>
  <p class="range-label muted">${label}</p>
  <div class="tiles">
    <div class="tile"><span>總時數（不含睡眠）</span><strong>${fmtH(s.totalHours)}</strong>${delta(s.totalHours, prev ? prev.totalHours : 0, "h")}</div>
    <div class="tile"><span>紀錄</span><strong>${s.entries}<small> 筆</small></strong>${delta(s.entries, prev ? prev.entries : 0, " 筆")}</div>
    <div class="tile"><span>有記錄的天數</span><strong>${s.daysLogged}${s.daysSoFar !== null ? `<small> / ${s.daysSoFar}</small>` : ""}</strong></div>
    <div class="tile"><span>連續記錄</span><strong>${s.streak}<small> 天</small></strong></div>
  </div>
  ${s.entries === 0 ? `<section class="card"><p class="muted">這段期間沒有紀錄。</p></section>` : ""}
  ${s.hours.length ? `<section class="card"><h2>時間分配</h2>${barList(s.hours.map(([cat, h]) => ({ label: CATEGORY_LABEL[cat] || cat, color: seriesVar(cat), value: h, text: `${fmtH(h)}（${Math.round((h / s.totalHours) * 100)}%）` })))}</section>` : ""}
  ${s.totalHours ? `<section class="card"><h2>每${daysBetween(start, end) > 62 ? "月" : "日"}工時</h2>${dailyChart(s, start, end, today)}</section>` : ""}
  ${s.tags.length ? `<section class="card"><h2>標籤（客戶、專案）</h2>${barList(s.tags.map(([t, n, h]) => ({ label: `#${t}`, color: "var(--series-1)", value: h || 0, text: `${h ? fmtH(h) + "・" : ""}${n} 筆` })))}</section>` : ""}
  ${
    s.metrics.length || s.moodAvg !== null || c.due
      ? `<section class="card"><h2>數量、心情與承諾</h2><dl class="kv">
      ${s.metrics.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${Math.round(v * 100) / 100}</dd>`).join("")}
      ${s.moodAvg !== null ? `<dt>心情平均</dt><dd>${s.moodAvg.toFixed(1)}（${s.moodDays} 天）</dd>` : ""}
      ${c.due ? `<dt>說到做到</dt><dd>${c.done} / ${c.due}${c.dropped ? `・取消 ${c.dropped}` : ""}${c.open ? `・未完成 ${c.open}` : ""}</dd>` : ""}
    </dl></section>`
      : ""
  }
  ${
    s.sleep
      ? `<section class="card"><h2>😴 睡眠</h2><dl class="kv">
      <dt>平均睡眠</dt><dd>${formatDuration(s.sleep.avg)}</dd>
      <dt>平均就寢</dt><dd>${s.sleep.avgBedtime}</dd>
      <dt>記錄天數</dt><dd>${s.sleep.nights} 晚</dd>
      ${s.sleep.rated ? `<dt>睡眠狀況</dt><dd>${SLEEP_QUALITY.map(([v, l]) => `${l} ${s.sleep.quality[v] || 0}`).join("・")}</dd>` : ""}
    </dl></section>`
      : ""
  }
  <section class="card"><h2>💪 肌肉痠痛</h2>${
    s.doms.days
      ? `<p class="muted totals">${s.doms.days} 天有記錄・<a href="#/doms">去記錄</a></p>${barList(
          s.doms.byMuscle.map(([k, n]) => ({ label: MUSCLE_LABEL[k] || k, value: n, text: `${n} 天`, color: "#ef8a3c" }))
        )}`
      : `<p class="muted">這段期間還沒有痠痛紀錄。</p><div class="form-actions"><a class="btn small" href="#/doms">💪 記錄今天的痠痛</a></div>`
  }</section>
  ${
    s.exercise.sessions
      ? `<section class="card"><h2>🏃 運動</h2><p class="muted totals">共 ${s.exercise.sessions} 次・${formatDuration(s.exercise.hours)}</p>${barList(
          Object.entries(s.exercise.byType)
            .sort((a, b) => b[1].h - a[1].h)
            .map(([t, v]) => ({ label: EXERCISE_LABEL[t] || t, color: seriesVar("exercise"), value: v.h, text: `${formatDuration(v.h)}・${v.n} 次` }))
        )}</section>`
      : ""
  }
  <section class="card"><h2>熱力圖（最近一年）</h2>${heatmap(entries, today)}</section>`;

  view.querySelector(".segmented:not(.stats-switch)").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-range]");
    if (!b) return;
    statsRange = { ...statsRange, kind: b.dataset.range };
    if (b.dataset.range === "custom") {
      statsRange.from = statsRange.from || addDays(today, -29);
      statsRange.to = statsRange.to || today;
    }
    viewStats();
  });
  view.querySelectorAll(".custom-range input").forEach((i) =>
    i.addEventListener("change", () => {
      statsRange = { kind: "custom", from: document.getElementById("from").value, to: document.getElementById("to").value };
      viewStats();
    })
  );
  view.querySelectorAll(".heat-scroll, .chart-scroll").forEach((el) => (el.scrollLeft = el.scrollWidth));
  bindTips(view);
}

function barList(rows) {
  const max = Math.max(...rows.map((r) => r.value), 0.0001);
  return `<ul class="bars">${rows
    .map(
      (r) => `<li><div class="bar-label"><span>${esc(r.label)}</span><span class="muted">${esc(r.text)}</span></div>
      <div class="bar-track"><div class="bar" style="width:${Math.max(1.5, (r.value / max) * 100)}%;background:${r.color}"></div></div></li>`
    )
    .join("")}</ul>`;
}

function dailyChart(s, start, end, today) {
  const last = end < today ? end : today;
  const first = start === "0000-01-01" ? Object.keys(s.hoursByDay).sort()[0] : start;
  if (!first) return "";
  const monthly = daysBetween(first, last) > 62;
  const buckets = new Map();
  for (let d = first; d <= last; d = addDays(d, 1)) buckets.set(monthly ? d.slice(0, 7) : d, {});
  for (const [d, cats] of Object.entries(s.hoursByDay)) {
    const k = monthly ? d.slice(0, 7) : d;
    if (!buckets.has(k)) continue;
    const b = buckets.get(k);
    for (const [c, h] of Object.entries(cats)) b[c] = (b[c] || 0) + h;
  }
  const keys = [...buckets.keys()];
  const max = Math.max(...[...buckets.values()].map((b) => Object.values(b).reduce((a, x) => a + x, 0)), 1);
  const W = Math.max(300, keys.length * 22);
  const H = 150;
  const pad = { l: 28, b: 20, t: 8 };
  const bw = Math.min(18, (W - pad.l) / keys.length - 4);
  const step = (W - pad.l) / keys.length;
  const y = (h) => H - pad.b - (h / max) * (H - pad.b - pad.t);
  const ticks = [0, max / 2, max].map((t) => Math.round(t * 10) / 10);
  const cats = SERIES.concat(["other"]);
  const used = new Set();
  let bars = "";
  keys.forEach((k, i) => {
    const b = buckets.get(k);
    let acc = 0;
    const x = pad.l + i * step + (step - bw) / 2;
    const parts = Object.entries(b).sort((a, c) => cats.indexOf(SERIES.includes(a[0]) ? a[0] : "other") - cats.indexOf(SERIES.includes(c[0]) ? c[0] : "other"));
    const total = parts.reduce((a, [, h]) => a + h, 0);
    parts.forEach(([c, h], j) => {
      used.add(SERIES.includes(c) ? c : "other");
      const y0 = y(acc + h);
      const hgt = Math.max(0, y(acc) - y0 - (j < parts.length - 1 ? 2 : 0));
      const top = j === parts.length - 1;
      bars += `<path d="${roundedTop(x, y0, bw, hgt, top ? 3 : 0)}" fill="${seriesVar(c)}"/>`;
      acc += h;
    });
    const label = monthly ? `${parseInt(k.slice(5), 10)} 月` : `${parseInt(k.slice(5, 7), 10)}/${parseInt(k.slice(8), 10)}`;
    const tip = `${label}：${total ? parts.map(([c, h]) => `${CATEGORY_LABEL[c] || c} ${formatDuration(h)}`).join("、") : "沒有工時"}`;
    bars += `<rect class="hit" x="${pad.l + i * step}" y="${pad.t}" width="${step}" height="${H - pad.b - pad.t}" data-tip="${esc(tip)}"/>`;
    const every = Math.ceil(keys.length / 10);
    if (i % every === 0 || i === keys.length - 1) bars += `<text class="axis" x="${x + bw / 2}" y="${H - 5}" text-anchor="middle">${label}</text>`;
  });
  const grid = ticks
    .map((t) => `<line class="grid" x1="${pad.l}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text class="axis" x="${pad.l - 4}" y="${y(t) + 3}" text-anchor="end">${t}</text>`)
    .join("");
  const legend =
    used.size > 1
      ? `<div class="legend">${[...used]
          .map((c) => `<span><i style="background:${seriesVar(c)}"></i>${c === "other" ? "其他" : CATEGORY_LABEL[c]}</span>`)
          .join("")}</div>`
      : "";
  return `<div class="chart-scroll"><svg class="chart" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="工時長條圖">${grid}${bars}</svg></div>${legend}`;
}

function roundedTop(x, y, w, h, r) {
  if (h <= 0) return "";
  r = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

// One bar per item (hours), with an optional dashed average line.
function barChart(items, { color, avg = null, label = "" } = {}) {
  const max = Math.max(...items.map((x) => x.value), avg || 0, 1);
  const top = Math.ceil(max);
  const W = items.length > 14 && items.length <= 31 ? 330 : Math.max(300, items.length * 22);
  const H = 160;
  const pad = { l: 28, b: 20, t: 10 };
  const step = (W - pad.l) / items.length;
  const bw = Math.min(items.length <= 12 ? 26 : 18, step - (step < 14 ? 3 : 4));
  const y = (h) => H - pad.b - (h / top) * (H - pad.b - pad.t);
  const ticks = [0, Math.round(top / 2), top];
  let out = ticks.map((t) => `<line class="grid" x1="${pad.l}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text class="axis" x="${pad.l - 4}" y="${y(t) + 3}" text-anchor="end">${t}</text>`).join("");
  const every = Math.ceil(items.length / 10);
  items.forEach((it, i) => {
    const x = pad.l + i * step + (step - bw) / 2;
    if (it.value > 0) out += `<path d="${roundedTop(x, y(it.value), bw, y(0) - y(it.value), 3)}" fill="${it.color || color}"/>`;
    out += `<rect class="hit" x="${pad.l + i * step}" y="${pad.t}" width="${step}" height="${H - pad.b - pad.t}" data-tip="${esc(it.tip)}"/>`;
    if ((items.length - 1 - i) % every === 0) out += `<text class="axis" x="${x + bw / 2}" y="${H - 5}" text-anchor="middle">${esc(it.label)}</text>`;
  });
  if (avg) out += `<line class="avg-line" x1="${pad.l}" x2="${W}" y1="${y(avg)}" y2="${y(avg)}"/>`;
  return `<div class="chart-scroll"><svg class="chart" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(label)}">${out}</svg></div>`;
}

function heatmap(entries, today) {
  const per = {};
  for (const e of entries) {
    per[e.date] = per[e.date] || { n: 0, h: 0 };
    per[e.date].n++;
    per[e.date].h += e.hours || 0;
  }
  const weeks = 53;
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const start = addDays(today, -dow - (weeks - 1) * 7);
  const cell = 12;
  const gap = 3;
  const left = 22;
  const top = 16;
  const W = left + weeks * (cell + gap);
  const H = top + 7 * (cell + gap);
  let out = "";
  let lastMonth = null;
  for (let w = 0; w < weeks; w++) {
    const ws = addDays(start, w * 7);
    const m = ws.slice(5, 7);
    if (m !== lastMonth && (w > 0 || parseInt(ws.slice(8), 10) <= 7)) {
      out += `<text class="axis" x="${left + w * (cell + gap)}" y="10">${parseInt(m, 10)}月</text>`;
    }
    lastMonth = m;
    for (let d = 0; d < 7; d++) {
      const date = addDays(ws, d);
      if (date > today) break;
      const v = per[date] || { n: 0, h: 0 };
      const level = v.n === 0 ? 0 : v.n === 1 ? 1 : v.n <= 3 ? 2 : v.n <= 5 ? 3 : 4;
      out += `<rect x="${left + w * (cell + gap)}" y="${top + d * (cell + gap)}" width="${cell}" height="${cell}" rx="2" class="heat l${level}" data-tip="${date}：${v.n} 筆${v.h ? `、${formatDuration(v.h)}` : ""}"/>`;
    }
  }
  [
    [0, "一"],
    [2, "三"],
    [4, "五"],
  ].forEach(([d, l]) => (out += `<text class="axis" x="0" y="${top + d * (cell + gap) + 10}">${l}</text>`));
  const legend = `<div class="legend heat-legend"><span>少</span>${[0, 1, 2, 3, 4].map((l) => `<i class="heat l${l}"></i>`).join("")}<span>多</span></div>`;
  return `<div class="heat-scroll"><svg class="chart" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="每日紀錄熱力圖">${out}</svg></div>${legend}`;
}

// Tap or hover a mark to see its value.
function bindTips(root) {
  const tip = document.getElementById("tip");
  const show = (el, x, y) => {
    tip.textContent = el.dataset.tip;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    tip.style.left = `${Math.min(Math.max(8, x - r.width / 2), innerWidth - r.width - 8)}px`;
    tip.style.top = `${Math.max(8, y - r.height - 12)}px`;
  };
  root.querySelectorAll("[data-tip]").forEach((el) => {
    el.addEventListener("pointerenter", (ev) => show(el, ev.clientX, ev.clientY));
    el.addEventListener("pointerdown", (ev) => show(el, ev.clientX, ev.clientY));
    el.addEventListener("pointerleave", () => (tip.hidden = true));
  });
}

// ---------- settings ----------

async function viewSettings(_, firstRun) {
  const seq = routeSeq;
  titleEl.textContent = "設定";
  const gh = `
  <section class="card">
    <h2>GitHub 連線</h2>
    <form id="settings-form" autocomplete="off">
      <label>Token<input type="password" name="token" value="${esc(settings.token)}" placeholder="github_pat_…" autocapitalize="off" spellcheck="false"></label>
      <details><summary>進階</summary>
        <div class="row">
          <label>Owner<input name="owner" value="${esc(settings.owner)}"></label>
          <label>Repo<input name="repo" value="${esc(settings.repo)}"></label>
        </div>
        <label>Branch<input name="branch" value="${esc(settings.branch)}"></label>
      </details>
      <div class="form-actions">
        ${settings.token ? `<button type="button" class="btn ghost danger" id="clear-btn">清除</button>` : ""}
        <button type="submit" class="btn primary">儲存並測試</button>
      </div>
      <p id="test-result" class="muted"></p>
    </form>
  </section>
`;
  if (seq !== routeSeq) return; // the user moved on while this page was loading
  view.innerHTML = `
  <section class="card version-card"><span class="muted">app 版本</span><strong>${APP_VERSION}</strong></section>
  ${firstRun ? `<section class="card notice"><h2>第一次使用</h2><p>這個 app 直接讀寫你的私人 repo。請先貼上 GitHub token，資料只存在這支手機的瀏覽器裡。</p></section>` : ""}
  ${firstRun ? gh : ""}
  <section class="card" id="place-card">
    <h2>天氣</h2>
    <h3 class="sub">資料來源（依優先順序）</h3>
    <ol class="source-list">
      <li><b>中央氣象署</b>・鄉鎮預報・<span class="${cwaKey() ? "ok" : "muted"}">${cwaKey() ? "已設定授權碼" : "未設定授權碼，略過"}</span></li>
      <li><b>Open-Meteo</b>・氣象署沒設定或失敗時使用</li>
      <li><b>MET Norway</b>・前兩個都連不上時的備用</li>
    </ol>
    <h3 class="sub">地點</h3>
    <label>城市（手機定位不能用時使用）
      <select id="place-city"><option value="">不設定</option>${CITIES.map(
        ([name]) => `<option value="${name}" ${placeSetting().city === name ? "selected" : ""}>${name}</option>`
      ).join("")}</select>
    </label>
    <label class="check"><input type="checkbox" id="place-fixed" ${placeSetting().fixed ? "checked" : ""}> 一律使用這個城市（不用手機定位）</label>
    <label>中央氣象署授權碼${cwaKey() ? "（已設定）" : ""}
      <input type="password" id="cwa-key" autocomplete="off" placeholder="${cwaKey() ? "已設定，留空不變" : "CWA-…"}">
    </label>
    <div class="form-actions">
      ${cwaKey() ? `<button type="button" class="btn ghost danger" id="cwa-clear">清除</button>` : ""}
      <button type="button" class="btn small" id="cwa-save">儲存授權碼</button>
    </div>
    <p class="muted">有授權碼時，天氣優先用氣象署的鄉鎮預報。授權碼只存在這支手機，只會傳給 opendata.cwa.gov.tw。</p>
  </section>
  ${settings.token ? `<section class="card" id="push-card">
    <h2>手機通知</h2>
    <p class="muted" id="push-status">檢查中…</p>
    <div class="form-actions" id="push-actions"></div>
    <h3 class="push-log-h">最近收到的推播</h3>
    <ul class="plain push-log" id="push-log"><li class="muted">讀取中…</li></ul>
    <p class="muted" id="storage-status"></p>
    <p class="muted" id="storage-marks"></p>
  </section>` : ""}
  ${firstRun ? "" : gh}
  <section class="card md">
    <h2>如何建立 token</h2>
    <ol>
      <li>打開 <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub → Fine-grained token</a></li>
      <li>Token name：<code>pa-app</code>；Expiration：選最長（到期前會無法同步，再建一把即可）</li>
      <li>Repository access：<b>Only select repositories</b> → 只選 <code>${esc(settings.repo)}</code></li>
      <li>Permissions → Repository permissions → <b>Contents：Read and write</b>（其他都不用開）</li>
      <li>Generate token，複製後貼到上面</li>
    </ol>
    <p class="muted">Token 只存在這個瀏覽器，只會傳給 api.github.com。換手機或清除瀏覽器資料後要重新貼上。</p>
  </section>`;

  const form = document.getElementById("settings-form");
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const next = {
      token: form.token.value.trim(),
      owner: form.owner.value.trim(),
      repo: form.repo.value.trim(),
      branch: form.branch.value.trim() || "main",
    };
    const result = document.getElementById("test-result");
    result.textContent = "測試中…";
    try {
      const info = await new Repo(next).check();
      if (info.permissions && info.permissions.push === false) throw Object.assign(new Error("Token 只有讀取權限，請開 Contents：Read and write"), { status: 0 });
      settings = next;
      saveSettings(settings);
      repo = new Repo(settings);
      cache.months.clear();
      cache.files.clear();
      cache.monthList = null;
      result.textContent = `✓ 已連線到 ${info.full_name}`;
      toast("已儲存");
      setTimeout(() => (location.hash = "#/today"), 600);
    } catch (e) {
      result.textContent = `✗ ${errorText(e)}`;
    }
  });
  if (settings.token) renderPush();
  const savePlace = () => {
    savePlaceSetting({ city: document.getElementById("place-city").value, fixed: document.getElementById("place-fixed").checked });
    toast("天氣地點已儲存");
  };
  document.getElementById("place-city").addEventListener("change", savePlace);
  document.getElementById("place-fixed").addEventListener("change", savePlace);
  document.getElementById("cwa-save").addEventListener("click", () => {
    const key = document.getElementById("cwa-key").value.trim();
    if (!key) return toast("請先貼上授權碼");
    saveCwaKey(key);
    toast("授權碼已儲存，回到今天會重新讀取天氣");
    viewSettings();
  });
  document.getElementById("cwa-clear")?.addEventListener("click", () => {
    saveCwaKey("");
    toast("授權碼已清除");
    viewSettings();
  });
  document.getElementById("clear-btn")?.addEventListener("click", () => {
    if (!confirm("清除這支手機上的 token？")) return;
    clearSettings();
    settings = loadSettings();
    repo = new Repo(settings);
    viewSettings(null, true);
  });
}

async function renderStorage() {
  const el = document.getElementById("storage-status");
  if (!el) return;
  const kept = await storageKept;
  el.textContent =
    kept === true
      ? "儲存：永久 ✓（Chrome 清理空間時不會清掉這個 app 的資料）"
      : kept === false
      ? "儲存：一般（Chrome 沒有給永久儲存；空間不足或清理時，記錄和離線資料可能被清掉）"
      : "儲存：這個瀏覽器不支援永久儲存";
}

// Shows when each store was first seen empty on this phone. A store whose
// time is later than the others was cleared at about that time.
async function renderMarks() {
  const el = document.getElementById("storage-marks");
  if (!el) return;
  const m = await storageMarks().catch(() => null);
  if (!m) return;
  const part = (name, x) => `${name} ${x ? taipeiStamp(x.at) + (x.fresh ? "（剛建立）" : "") : "讀不到"}`;
  el.textContent = `儲存標記（建立時間）：${part("Cache", m.cache)}・${part("IndexedDB", m.idb)}・${part("localStorage", m.local)}`;
}

async function renderPushLog() {
  renderStorage();
  await renderMarks();
  const el = document.getElementById("push-log");
  if (!el) return;
  const list = await readReceipts().catch(() => []);
  el.innerHTML = list.length
    ? list
        .map((r) => `<li>${esc(taipeiStamp(r.at))}　${esc(r.title || "")}${r.shown === false ? `　<span class="miss">沒有顯示${r.error ? `（${esc(r.error)}）` : ""}</span>` : ""}</li>`)
        .join("")
    : `<li class="muted">這支手機還沒有收到推播的紀錄（V1.01 起開始記錄）。</li>`;
}

async function renderPush() {
  renderPushLog();
  const status = document.getElementById("push-status");
  const actions = document.getElementById("push-actions");
  if (!status) return;
  if (!pushSupported()) {
    status.textContent = "這個瀏覽器不支援推播通知。請用 Chrome 打開，並加到主畫面。";
    actions.innerHTML = "";
    return;
  }
  const { sub, stale } = await currentSubscription().catch(() => ({ sub: null, stale: false }));
  const denied = Notification.permission === "denied";
  // The phone still holds a subscription the repo no longer lists: the push
  // service reported it expired, so no notification reaches this phone.
  let dropped = false;
  if (sub) {
    cache.files.delete(PUSH_PATH);
    const text = await getText(PUSH_PATH).catch(() => undefined);
    dropped = text !== undefined && !listed(text, sub.endpoint);
  }
  status.textContent = dropped
    ? "⚠️ 這支手機的通知已失效（推播服務回報過期），晨報和晚上回顧收不到。請按「重新開啟通知」。"
    : sub
    ? "✓ 已開啟。晨報和晚上回顧會從這個 app 跳通知。"
    : stale
    ? "通知金鑰已更新，請按「開啟通知」重新開啟一次。"
    : denied
    ? "通知權限被封鎖了。請到手機設定 → 應用程式 → Chrome → 通知，允許後再回來開啟。"
    : "還沒開啟。開啟後，晨報和晚上回顧會直接從這個 app 跳通知。";
  actions.innerHTML = dropped
    ? `<button type="button" class="btn primary" id="push-renew">重新開啟通知</button>`
    : sub
    ? `<button type="button" class="btn ghost" id="push-test">本機測試</button><button type="button" class="btn ghost danger" id="push-off">關閉通知</button>`
    : `<button type="button" class="btn primary" id="push-on" ${denied ? "disabled" : ""}>開啟通知</button>`;
  const run = async (btn, fn, done) => {
    btn.disabled = true;
    try {
      await fn();
      if (done) toast(done);
    } catch (e) {
      toast(errorText(e), true);
    }
    renderPush();
  };
  document.getElementById("push-on")?.addEventListener("click", (ev) => run(ev.target, () => enablePush(repo).then(() => setPushOff(false)), "通知已開啟"));
  document.getElementById("push-renew")?.addEventListener("click", (ev) => run(ev.target, () => enablePush(repo, { fresh: true }).then(() => setPushOff(false)), "通知已重新開啟"));
  document.getElementById("push-off")?.addEventListener("click", (ev) => {
    if (confirm("關閉這支手機的通知？")) run(ev.target, () => disablePush(repo).then(() => setPushOff(true)), "通知已關閉");
  });
  document.getElementById("push-test")?.addEventListener("click", (ev) => run(ev.target, showLocalTest));
}

// ---------- boot ----------

// Ask Chrome to keep this app's storage (push receipt log, offline queue,
// service worker cache) when it clears space. Chrome decides without a prompt;
// an installed app with notifications on is usually granted.
async function keepStorage() {
  if (!navigator.storage || !navigator.storage.persist) return null;
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return null;
  }
}
const storageKept = keepStorage();

document.getElementById("refresh").addEventListener("click", () => {
  cache.months.clear();
  cache.files.clear();
  cache.monthList = null;
  cache.repairs = null;
  route();
});
document.addEventListener("pointerdown", (ev) => {
  if (!ev.target.closest("[data-tip]")) document.getElementById("tip").hidden = true;
});
// ---------- month picker (opened from the date in dateNav) ----------

const WEEK_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

function monthAdd(ym, n) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function renderPicker(box, ym, selected, base) {
  const [y, m] = ym.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const today = todayTaipei();
  let logged = new Set();
  try {
    const month = await getMonth(ym);
    logged = new Set([...month.days].filter(([, d]) => d.entries.length).map(([k]) => k));
  } catch {}
  if (!box.isConnected) return;
  const cells = [];
  for (let i = 0; i < first; i++) cells.push(`<span></span>`);
  for (let d = 1; d <= days; d++) {
    const iso = `${ym}-${String(d).padStart(2, "0")}`;
    const cls = [iso === today && "today", iso === selected && "sel", logged.has(iso) && "has"].filter(Boolean).join(" ");
    cells.push(`<a href="#/${base}/${iso}" class="${cls}">${d}</a>`);
  }
  box.innerHTML = `<div class="cal-head">
      <button type="button" class="icon-btn" data-cal-move="-1" aria-label="上個月">‹</button>
      <strong>${y} 年 ${m} 月</strong>
      <button type="button" class="icon-btn" data-cal-move="1" aria-label="下個月">›</button>
    </div>
    <div class="cal-grid">${WEEK_LABELS.map((w) => `<b>${w}</b>`).join("")}${cells.join("")}</div>
    <div class="cal-foot"><a href="#/${base}/${today}" class="btn small">今天</a></div>`;
  box.dataset.ym = ym;
}

function closePicker() {
  document.getElementById("cal-pop")?.remove();
}

document.addEventListener("click", (ev) => {
  const open = ev.target.closest("[data-cal-open]");
  if (open) {
    if (document.getElementById("cal-pop")) return closePicker();
    const pop = document.createElement("div");
    pop.id = "cal-pop";
    pop.innerHTML = `<div class="cal-backdrop"></div><div class="cal-box" role="dialog" aria-label="選擇日期"></div>`;
    document.body.appendChild(pop);
    const box = pop.querySelector(".cal-box");
    box.dataset.sel = open.dataset.calOpen;
    box.dataset.base = open.dataset.calBase;
    renderPicker(box, open.dataset.calOpen.slice(0, 7), open.dataset.calOpen, open.dataset.calBase);
    return;
  }
  const pop = document.getElementById("cal-pop");
  if (!pop) return;
  const move = ev.target.closest("[data-cal-move]");
  if (move) {
    const box = pop.querySelector(".cal-box");
    renderPicker(box, monthAdd(box.dataset.ym, Number(move.dataset.calMove)), box.dataset.sel, box.dataset.base);
    return;
  }
  if (ev.target.closest(".cal-backdrop") || ev.target.closest(".cal-grid a, .cal-foot a")) closePicker();
});
window.addEventListener("hashchange", closePicker);

// The 今天 tab icon shows today's date (Asia/Taipei) and turns over at midnight.
function updateCalendarIcon() {
  const [, m, d] = todayTaipei().split("-").map(Number);
  document.getElementById("cal-month").textContent = `${m}月`;
  document.getElementById("cal-day").textContent = String(d);
}
updateCalendarIcon();
setInterval(updateCalendarIcon, 60000);
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && updateCalendarIcon());

window.addEventListener("hashchange", route);
document.getElementById("outbox-btn").addEventListener("click", () => (location.hash = "#/outbox"));
// Coming back to the app (e.g. from a notification): drop what was read
// earlier so the brief, review and log are fetched fresh.
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > 60000) {
    cache.files.clear();
    cache.months.clear();
    cache.monthList = null;
    cache.repairs = null;
    route();
  }
});
window.addEventListener("online", () => {
  offlineUntil = 0;
  flushOutbox();
});
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && flushOutbox());
setInterval(() => outbox.count() && navigator.onLine !== false && flushOutbox(), 60000);
updateOutboxButton();
flushOutbox();
if (!location.hash) history.replaceState(null, "", "#/today");
route();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
