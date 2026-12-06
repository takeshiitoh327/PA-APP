// Reads and edits the daily log format used by personal-assistant
// (logs/YYYY-MM.md, see .claude/skills/log/SKILL.md there):
//
//   ## 2026-10-28 (Wed) · mood 4
//   - 13:30 · work · 3h · 製作控制盤 #client [panels=2]
//   - 08:00 · work · 3h50m · 迎廣 50T 配盤配線 @迎廣50T #迎廣 #wiring
//
// "@name" is the project; one phase tag (see PHASES) says which part of it.

export const CATEGORIES = [
  ["work", "工作"],
  ["meeting", "會議"],
  ["learning", "學習"],
  ["health", "健康"],
  ["life", "生活"],
  ["family", "家庭"],
  ["social", "社交"],
  ["finance", "財務"],
  ["errand", "雜事"],
  ["idea", "想法"],
  ["exercise", "運動"],
  ["sleep", "睡眠"],
  ["meditation", "冥想"],
  ["reading", "閱讀"],
  ["plan", "計畫"],
];

// Phases of a panel project, stored as a tag on work entries.
export const PHASES = [
  ["layout", "製作電盤"],
  ["wiring", "配盤配線"],
  ["front-wiring", "面板配線"],
  ["ext-wiring", "外線製作"],
  ["program", "程式編寫"],
  ["shop-test", "公司測試"],
  ["site-work", "現場施工"],
  ["test", "現場測試"],
  ["bom", "BOM表報價"],
  ["other", "其他"],
];

// Project hours are split into work done in the user's own shop (公司工時)
// and work at the customer's site (現場工時).
export const PHASE_GROUPS = [
  ["shop", "公司工時"],
  ["site", "現場工時"],
];
export const PHASE_GROUP = {
  layout: "shop",
  wiring: "shop",
  "front-wiring": "shop",
  "ext-wiring": "shop",
  program: "shop",
  "shop-test": "shop",
  bom: "shop",
  other: "shop",
  "site-work": "site",
  test: "site",
};

// Site phases can be done by several people: [crew=N] on the entry, and
// person-hours = hours × crew.
export const CREW_PHASES = ["site-work", "test"];

export function crewOf(e) {
  const n = Math.round((e.metrics && e.metrics.crew) || 1);
  return n > 0 ? n : 1;
}

// The same line with the crew size set (1 removes it).
export function withCrew(line, n) {
  const base = line.replace(/ \[crew=\d+(?:\.\d+)?\]/, "");
  return n > 1 ? `${base} [crew=${n}]` : base;
}

export function normalizeProject(name) {
  return String(name || "").trim().replace(/^@/, "").replace(/\s+/g, "");
}

export const EXERCISES = [
  ["run", "跑步"],
  ["walk", "走路"],
  ["bike", "騎車"],
  ["gym", "重訓"],
  ["basketball", "籃球"],
  ["badminton", "羽球"],
  ["pickleball", "匹克球"],
  ["other", "其他運動"],
];

// Indoor machines are logged as their exercise type with the machine's name
// as the text (`跑步機 #run`, `健身車 #bike`), as the log skill describes.
export const EXERCISE_PRESETS = [
  ["run", "跑步機"],
  ["bike", "健身車"],
];

// Sleep is filed under the day you wake up, with its bedtime as the time,
// so a bedtime from the evening before sorts to the top of that day.
export function sortKey(e) {
  return e.category === "sleep" && e.time >= "12:00" ? `-${e.time}` : e.time;
}
export const CATEGORY_LABEL = Object.fromEntries(CATEGORIES);

const DAY_RE = /^## (\d{4}-\d{2}-\d{2})\b(?:.*?mood (\d(?:\.\d)?))?/;
const ENTRY_RE = /^- (\d{1,2}:\d{2}) · ([\w-]+) · (.*)$/;
const DURATION_RE = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+)m)?$/;
const TAG_RE = /(?<![\p{L}\p{N}_&])#([\p{L}\p{N}_-]+)/gu;
const METRIC_RE = /\[([\p{L}\p{N}_-]+)=(-?\d+(?:\.\d+)?)\]/gu;
const DUE_RE = /\(due (\d{4}-\d{2}-\d{2})\)/;
// A postponed plan keeps its first due date as "(was due YYYY-MM-DD)".
const WAS_DUE_RE = /\(was due \d{4}-\d{2}-\d{2}\)/g;
const PROJECT_RE = /(?<![\p{L}\p{N}_.])@([\p{L}\p{N}_.\-]+)/u;
// Weather lines under a day's heading: "> 天氣：" (morning reading) and
// "> 晚上天氣：" (evening reading, after 20:30).
const WEATHER_RE = /^> (晚上)?天氣：(.*)$/;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function weekday(date) {
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

export function monthPath(date) {
  return `logs/${date.slice(0, 7)}.md`;
}

export function parseDuration(text) {
  const m = DURATION_RE.exec(text.trim());
  if (!m || !(m[1] || m[2])) return null;
  return parseFloat(m[1] || 0) + parseInt(m[2] || 0, 10) / 60;
}

export function formatDuration(hours) {
  const total = Math.round(hours * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h ? `${h}h` : ""}${m ? `${m}m` : ""}` || "0m";
}

export function parseEntryLine(line) {
  const m = ENTRY_RE.exec(line);
  if (!m) return null;
  const rest = m[3].split(" · ");
  let hours = null;
  let text = m[3];
  if (rest.length >= 2) {
    hours = parseDuration(rest[0]);
    if (hours !== null) text = rest.slice(1).join(" · ");
  }
  const tags = [...text.matchAll(TAG_RE)].map((t) => t[1].toLowerCase());
  const metrics = {};
  for (const [, k, v] of text.matchAll(METRIC_RE)) metrics[k] = (metrics[k] || 0) + parseFloat(v);
  const due = DUE_RE.exec(text);
  const project = PROJECT_RE.exec(text);
  return {
    time: m[1].padStart(5, "0"),
    category: m[2].toLowerCase(),
    hours,
    text,
    plain: text.replace(TAG_RE, "").replace(METRIC_RE, "").replace(DUE_RE, "").replace(WAS_DUE_RE, "").replace(new RegExp(PROJECT_RE.source, "gu"), "").replace(/\s+/g, " ").trim(),
    project: project ? project[1] : null,
    tags,
    metrics,
    due: due ? due[1] : null,
    status: tags.includes("done") ? "done" : tags.includes("dropped") ? "dropped" : "open",
    line,
  };
}

// Returns Map(date -> { mood, entries }) in file order.
export function parseMonth(text) {
  const days = new Map();
  let current = null;
  for (const line of (text || "").split("\n")) {
    const d = DAY_RE.exec(line);
    if (d) {
      current = { date: d[1], mood: d[2] ? parseFloat(d[2]) : null, weather: null, weatherEvening: null, entries: [] };
      days.set(d[1], current);
      continue;
    }
    const w = current && WEATHER_RE.exec(line);
    if (w) {
      if (w[1]) current.weatherEvening = w[2];
      else current.weather = w[2];
      continue;
    }
    const e = current && parseEntryLine(line);
    if (e) {
      e.date = current.date;
      current.entries.push(e);
    }
  }
  // Show each day from early to late even if the file is out of order
  // (last night's sleep first).
  for (const day of days.values()) day.entries.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  return days;
}

export function buildEntryLine({ time, category, hours, text, tags = [], metrics = [], due, project }) {
  const parts = [`- ${time} · ${category}`];
  if (hours) parts.push(formatDuration(hours));
  let body = text.replace(/\s*\n\s*/g, "；").trim();
  if (due) body += ` (due ${due})`;
  if (normalizeProject(project)) body += ` @${normalizeProject(project)}`;
  for (const t of tags) body += ` #${t}`;
  for (const [k, v] of metrics) body += ` [${k}=${v}]`;
  parts.push(body);
  return parts.join(" · ");
}

// Normalizes a tag the way the log skill does: no spaces, ASCII lowercased.
export function normalizeTag(tag) {
  return tag.trim().replace(/^#/, "").replace(/\s+/g, "-").replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function dayHeading(date, mood) {
  return `## ${date} (${weekday(date)})${mood ? ` · mood ${mood}` : ""}`;
}

function findDay(lines, date) {
  const start = lines.findIndex((l) => l.startsWith(`## ${date}`));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith("## ")) end++;
  return { start, end };
}

function ensureDay(lines, date) {
  let day = findDay(lines, date);
  if (day) return day;
  let at = lines.findIndex((l) => {
    const m = DAY_RE.exec(l);
    return m && m[1] > date;
  });
  const block = [dayHeading(date), ""];
  if (at < 0) {
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    lines.push("", ...block);
  } else {
    lines.splice(at, 0, ...block);
  }
  return findDay(lines, date);
}

function finish(lines) {
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\n*$/, "\n");
}

function newFile(date) {
  return [`# Daily log — ${date.slice(0, 7)}`, ""];
}

export function addEntry(text, date, line) {
  const lines = text ? text.replace(/\n*$/, "").split("\n") : newFile(date);
  const day = ensureDay(lines, date);
  const added = parseEntryLine(line);
  // The same line twice in a day is a double tap: keep one.
  if (lines.slice(day.start + 1, day.end).includes(line)) return finish(lines);
  // One sleep per night: a new sleep entry replaces the day's earlier one.
  if (added && added.category === "sleep") {
    const old = lines.slice(day.start + 1, day.end).findIndex((l) => {
      const e = parseEntryLine(l);
      return e && e.category === "sleep";
    });
    if (old >= 0) {
      lines.splice(day.start + 1 + old, 1);
      return addEntry(finish(lines), date, line);
    }
  }
  const key = sortKey(added);
  let at = day.start + 1;
  while (at < day.end && WEATHER_RE.test(lines[at])) at++;
  for (let i = day.start + 1; i < day.end; i++) {
    const e = parseEntryLine(lines[i]);
    if (e && sortKey(e) <= key) at = i + 1;
  }
  lines.splice(at, 0, line);
  return finish(lines);
}

export function replaceEntry(text, date, oldLine, newLine) {
  const lines = text.split("\n");
  const day = findDay(lines, date);
  if (!day) throw new Error("找不到這一天");
  const i = lines.slice(day.start, day.end).indexOf(oldLine);
  if (i < 0) throw new Error("找不到這筆紀錄，可能已被修改，請重新整理");
  lines.splice(day.start + i, 1);
  if (newLine === null) return finish(lines);
  // Re-insert so an edited time moves the entry to its place in the day.
  return addEntry(finish(lines), date, newLine);
}

// Puts a weather line right under the day's heading (morning first, then
// evening), replacing an earlier line of the same kind.
export function setWeather(text, date, line) {
  const lines = text ? text.replace(/\n*$/, "").split("\n") : newFile(date);
  const day = ensureDay(lines, date);
  const evening = !!(WEATHER_RE.exec(line) || [])[1];
  const block = lines.slice(day.start + 1, day.end);
  const same = block.findIndex((l) => {
    const m = WEATHER_RE.exec(l);
    return m && !!m[1] === evening;
  });
  if (same >= 0) lines[day.start + 1 + same] = line;
  else {
    const morning = block.findIndex((l) => {
      const m = WEATHER_RE.exec(l);
      return m && !m[1];
    });
    lines.splice(evening && morning >= 0 ? day.start + 2 + morning : day.start + 1, 0, line);
  }
  return finish(lines);
}

export function setMood(text, date, mood) {
  const lines = text ? text.replace(/\n*$/, "").split("\n") : newFile(date);
  const day = ensureDay(lines, date);
  lines[day.start] = dayHeading(date, mood);
  return finish(lines);
}
