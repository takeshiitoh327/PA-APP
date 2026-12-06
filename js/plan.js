// The weekly exercise plan, notes/exercise-plan.md in the personal-assistant
// repo, filled in from 習慣 → 運動 → 週計劃:
//
//   # Exercise plan
//
//   ## 2026-12-06
//   - 2026-12-06 (Sun) · badminton · 和朋友
//   - 2026-12-08 (Tue) · gym · 胸背
//   - 2026-12-10 (Thu) · rest
//
// One section per week, headed by the week's first day (Sunday), newest
// first. Days left empty are not written. The note is optional.

export const PLAN_PATH = "notes/exercise-plan.md";

export const PLAN_TYPES = [
  ["gym", "重訓"],
  ["badminton", "羽球"],
  ["basketball", "籃球"],
  ["pickleball", "匹克球"],
  ["treadmill", "跑步機"],
  ["bike", "健身車"],
  ["run", "跑步"],
  ["walk", "走路"],
  ["other", "其他"],
  ["rest", "休息"],
];
export const PLAN_LABEL = Object.fromEntries(PLAN_TYPES);

// Which logged exercise types count as doing a planned type.
export const PLAN_MATCH = { treadmill: ["run"], bike: ["bike"] };

const HEADER = `# Exercise plan

Filled in from the PWA (習慣 → 運動 → 週計劃). One section per week, headed by its first day, newest first. Line format: \`- YYYY-MM-DD (Ddd) · type · note\`; types: ${PLAN_TYPES.map(([k]) => k).join(", ")}.
`;
const WEEK_RE = /^## (\d{4}-\d{2}-\d{2})\s*$/;
const DAY_RE = /^- (\d{4}-\d{2}-\d{2}) \(\w{3}\) · ([\w-]+)(?: · (.*))?$/;
const EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// Map(weekStart -> Map(date -> { type, note }))
export function parsePlan(text) {
  const weeks = new Map();
  let cur = null;
  for (const line of (text || "").split("\n")) {
    const w = WEEK_RE.exec(line);
    if (w) {
      cur = new Map();
      weeks.set(w[1], cur);
      continue;
    }
    const d = cur && DAY_RE.exec(line.trim());
    if (d) cur.set(d[1], { type: d[2], note: (d[3] || "").trim() });
  }
  return weeks;
}

export function planLine(date, { type, note }) {
  const wd = EN[new Date(`${date}T00:00:00Z`).getUTCDay()];
  const clean = (note || "").replace(/\s+/g, " ").replace(/ · /g, "・").trim();
  return `- ${date} (${wd}) · ${type}${clean ? ` · ${clean}` : ""}`;
}

// Replaces (or adds) one week's section; days = [{ date, type, note }],
// empty types are left out. The text before the first week is kept; the
// weeks are written back newest first, one blank line apart.
export function setWeek(text, week, days) {
  const src = text && text.trim() ? text : HEADER;
  const lines = src.split("\n");
  const first = lines.findIndex((l) => WEEK_RE.test(l));
  const head = (first < 0 ? lines : lines.slice(0, first)).join("\n").replace(/\s+$/, "");
  const weeks = parsePlan(src);
  const body = days.filter((d) => d.type);
  if (body.length) weeks.set(week, new Map(body.map((d) => [d.date, { type: d.type, note: d.note || "" }])));
  else weeks.delete(week);
  const sections = [...weeks.keys()]
    .sort()
    .reverse()
    .map((w) => [`## ${w}`, ...[...weeks.get(w).entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, v]) => planLine(d, v))].join("\n"));
  return [head, ...sections].join("\n\n") + "\n";
}
