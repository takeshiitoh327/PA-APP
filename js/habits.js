// Weekly exercise and meditation targets from notes/habits.md in the
// personal-assistant repo, and the record for one week. Mirrors
// `scripts/log_stats.py --habits` there so both report the same numbers.
//
// The machine lines in notes/habits.md look like:
//   - week-starts: sun
//   - exercise-days: sun, mon, tue, wed, sat
//   - exercise-per-week: 2      (optional: sessions a week, raised step by step;
//                                default one per exercise day)
//   - gym-per-week: 1
//   - gym-days: tue, wed        (optional: preferred weight-training days)
//   - meditation-time: 21:00

import { addDays } from "./stats.js";

export const HABITS_PATH = "notes/habits.md";
const KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const ZH = { mon: "一", tue: "二", wed: "三", thu: "四", fri: "五", sat: "六", sun: "日" };

const dayKey = (date) => KEYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7];

// null when the file is missing or sets no exercise days.
export function parseHabits(text) {
  if (!text) return null;
  const t = { weekStarts: "sun", exerciseDays: [], exercisePerWeek: 0, gymPerWeek: 0, gymDays: [], meditationTime: null };
  for (const raw of text.split("\n")) {
    const m = /^- (week-starts|exercise-days|exercise-per-week|gym-per-week|gym-days|meditation-time): (.+)$/.exec(raw.trim());
    if (!m) continue;
    const v = m[2].trim();
    if (m[1] === "week-starts") t.weekStarts = v.toLowerCase().slice(0, 3);
    else if (m[1] === "exercise-days" || m[1] === "gym-days") t[m[1] === "gym-days" ? "gymDays" : "exerciseDays"] = v.split(",").map((d) => d.trim().toLowerCase().slice(0, 3)).filter((d) => KEYS.includes(d));
    else if (m[1] === "gym-per-week") t.gymPerWeek = parseInt(v, 10) || 0;
    else if (m[1] === "exercise-per-week") t.exercisePerWeek = parseInt(v, 10) || 0;
    else t.meditationTime = v;
  }
  return t.exerciseDays.length || t.meditationTime ? t : null;
}

export function weekStart(date, targets) {
  const start = KEYS.indexOf(targets.weekStarts);
  const back = (KEYS.indexOf(dayKey(date)) - start + 7) % 7;
  return addDays(date, -back);
}

const firstTag = (e) => e.tags.find((t) => !["done", "dropped", "moved"].includes(t)) || "other";

// The weekly session target: exercise-per-week, or one per exercise day.
export const sessionTarget = (targets) => targets.exercisePerWeek || targets.exerciseDays.length;

// plan: Map(weekStart -> Map(date -> {type, note})) from js/plan.js. A week
// with a plan has its planned (non-rest) days as exercise days; without one,
// the exercise days from notes/habits.md apply.
export function habitWeek(entries, ref, today, targets, plan = new Map()) {
  const start = weekStart(ref, targets);
  const planned = new Set(targets.exerciseDays);
  const weekPlan = new Map();
  for (const days of plan.values()) for (const [d, p] of days) if (d >= start && d <= addDays(start, 6)) weekPlan.set(d, p);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    const ex = entries.filter((e) => e.date === date && e.category === "exercise");
    const med = entries.filter((e) => e.date === date && e.category === "meditation");
    const read = entries.filter((e) => e.date === date && e.category === "reading");
    days.push({
      date,
      key: dayKey(date),
      weekdayZh: ZH[dayKey(date)],
      exerciseDay: weekPlan.size ? Boolean(weekPlan.get(date) && weekPlan.get(date).type !== "rest") : planned.has(dayKey(date)),
      status: date < today ? "past" : date === today ? "today" : "future",
      exercise: ex.map((e) => ({ type: firstTag(e), minutes: Math.round((e.hours || 0) * 60), plain: e.plain || "" })),
      gym: ex.some((e) => e.tags.includes("gym")),
      meditationMinutes: Math.round(med.reduce((a, e) => a + (e.hours || 0) * 60, 0)),
      meditated: med.length > 0,
      readingMinutes: Math.round(read.reduce((a, e) => a + (e.hours || 0) * 60, 0)),
    });
  }
  const done = days.filter((d) => d.exercise.length);
  const gym = days.filter((d) => d.gym).length;
  const gymNeeded = Math.max(0, targets.gymPerWeek - gym);
  const left = days.filter((d) => d.exerciseDay && d.status !== "past" && !d.exercise.length).map((d) => d.date);
  // Suggest weight training today when some is still needed and today is a
  // preferred gym day, or no preferred day is left this week (catch up), or,
  // with no preferred days set, when the days left are only just enough.
  const td = days.find((d) => d.status === "today");
  let suggestGym = false;
  if (td && td.exerciseDay && !td.exercise.length && gymNeeded) {
    const gymDays = targets.gymDays || [];
    suggestGym = gymDays.length
      ? gymDays.includes(td.key) || !days.some((d) => d.status === "future" && d.exerciseDay && gymDays.includes(d.key))
      : gymNeeded >= left.length;
  }
  const medDue = days.filter((d) => d.status === "past" || (d.status === "today" && d.meditated));
  const medDates = new Set(entries.filter((e) => e.category === "meditation").map((e) => e.date));
  let s = medDates.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (medDates.has(s)) {
    streak++;
    s = addDays(s, -1);
  }
  return {
    start,
    end: addDays(start, 6),
    days,
    targets: { sessions: sessionTarget(targets), gym: targets.gymPerWeek, meditationTime: targets.meditationTime },
    exercise: {
      sessions: done.length,
      gym,
      minutes: days.reduce((a, d) => a + d.exercise.reduce((b, x) => b + x.minutes, 0), 0),
      missed: days.filter((d) => d.exerciseDay && d.status === "past" && !d.exercise.length).map((d) => d.date),
      left,
      gymNeeded,
      suggestGym,
    },
    meditation: {
      days: medDue.filter((d) => d.meditated).length,
      daysSoFar: medDue.length,
      minutes: days.reduce((a, d) => a + d.meditationMinutes, 0),
      streak,
    },
    // Same as log_stats.py --habits: a reading day is a day with reading minutes.
    reading: {
      days: days.filter((d) => d.readingMinutes).length,
      minutes: days.reduce((a, d) => a + d.readingMinutes, 0),
    },
  };
}

// ---------- periods: week (per notes/habits.md), month, quarter ----------

export const PERIODS = [
  ["week", "週"],
  ["month", "月"],
  ["quarter", "季"],
];

export function periodRange(kind, ref, targets) {
  if (kind === "week") {
    const s = weekStart(ref, targets);
    return [s, addDays(s, 6)];
  }
  const y = Number(ref.slice(0, 4));
  const m = Number(ref.slice(5, 7));
  const firstMonth = kind === "quarter" ? Math.floor((m - 1) / 3) * 3 + 1 : m;
  const span = kind === "quarter" ? 3 : 1;
  const start = `${y}-${String(firstMonth).padStart(2, "0")}-01`;
  const next = new Date(Date.UTC(y, firstMonth - 1 + span, 1));
  return [start, addDays(next.toISOString().slice(0, 10), -1)];
}

export function shiftPeriod(kind, ref, n, targets) {
  if (kind === "week") return addDays(weekStart(ref, targets), 7 * n);
  const d = new Date(`${ref.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + (kind === "quarter" ? 3 : 1) * n);
  return d.toISOString().slice(0, 10);
}

export function periodLabel(kind, start, end) {
  const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
  if (kind === "week") return `${start.slice(0, 4)} 年 ${md(start)}–${md(end)}`;
  if (kind === "month") return `${start.slice(0, 4)} 年 ${Number(start.slice(5, 7))} 月`;
  return `${start.slice(0, 4)} 年第 ${Math.floor((Number(start.slice(5, 7)) - 1) / 3) + 1} 季（${Number(start.slice(5, 7))}–${Number(end.slice(5, 7))} 月）`;
}

// Week buckets inside [start, end], each clipped to the range.
function weekBuckets(start, end, targets) {
  const out = [];
  for (let s = weekStart(start, targets); s <= end; s = addDays(s, 7)) {
    out.push({ start: s < start ? start : s, end: addDays(s, 6) > end ? end : addDays(s, 6) });
  }
  return out;
}

const minutesOf = (e) => Math.round((e.hours || 0) * 60);

// Exercise in [start, end] against the weekly plan (Map(week -> Map(date -> {type, note}))).
export function exerciseStats(entries, plan, start, end, today, targets) {
  const ex = entries.filter((e) => e.category === "exercise" && e.date >= start && e.date <= end);
  const byDate = new Map();
  for (const e of ex) {
    if (!byDate.has(e.date)) byDate.set(e.date, []);
    byDate.get(e.date).push(e);
  }
  const planned = [];
  for (const days of plan.values()) {
    for (const [d, p] of days) if (d >= start && d <= end && p.type !== "rest") planned.push({ date: d, ...p });
  }
  // Today counts once it is done; until then it is still ahead.
  const plannedPast = planned.filter((p) => p.date < today || (p.date === today && byDate.has(p.date)));
  const byType = {};
  for (const e of ex) {
    const t = firstTag(e);
    byType[t] = byType[t] || { n: 0, minutes: 0 };
    byType[t].n++;
    byType[t].minutes += minutesOf(e);
  }
  const weeks = weekBuckets(start, end, targets).map((w) => {
    const inW = (d) => d >= w.start && d <= w.end;
    return {
      ...w,
      sessions: [...byDate.keys()].filter(inW).length,
      minutes: ex.filter((e) => inW(e.date)).reduce((a, e) => a + minutesOf(e), 0),
      gym: [...byDate.entries()].filter(([d, l]) => inW(d) && l.some((e) => e.tags.includes("gym"))).length,
      planned: planned.filter((p) => inW(p.date)).length,
      planDone: planned.filter((p) => inW(p.date) && byDate.has(p.date)).length,
    };
  });
  // Target over the range: exercise days in it, scaled to exercise-per-week.
  let exDays = 0;
  let span = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    span++;
    if (targets.exerciseDays.includes(dayKey(d))) exDays++;
  }
  const perWeek = sessionTarget(targets);
  const target = targets.exerciseDays.length ? Math.round((exDays * perWeek) / targets.exerciseDays.length) : 0;
  return {
    days: byDate.size,
    sessions: ex.length,
    minutes: ex.reduce((a, e) => a + minutesOf(e), 0),
    gym: [...byDate.values()].filter((l) => l.some((e) => e.tags.includes("gym"))).length,
    gymTarget: targets.gymPerWeek * Math.round(span / 7),
    sessionTarget: target,
    planned: planned.length,
    plannedSoFar: plannedPast.length,
    planDone: plannedPast.filter((p) => byDate.has(p.date)).length,
    byType,
    weeks,
  };
}

// Meditation or reading in [start, end]: days, minutes, streaks and what was done.
export function practiceStats(entries, category, start, end, today) {
  const all = entries.filter((e) => e.category === category);
  const sel = all.filter((e) => e.date >= start && e.date <= end).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const dates = new Set(sel.map((e) => e.date));
  const lastDay = end < today ? end : today;
  const daysSoFar = lastDay < start ? 0 : Math.round((Date.parse(lastDay) - Date.parse(start)) / 864e5) + 1;
  let longest = 0;
  let run = 0;
  for (let d = start; d <= lastDay; d = addDays(d, 1)) {
    run = dates.has(d) ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  const allDates = new Set(all.map((e) => e.date));
  let s = allDates.has(today) ? today : addDays(today, -1);
  let current = 0;
  while (allDates.has(s)) {
    current++;
    s = addDays(s, -1);
  }
  const minutes = sel.reduce((a, e) => a + minutesOf(e), 0);
  const daily = [];
  for (let d = start; d <= end; d = addDays(d, 1)) daily.push({ date: d, minutes: sel.filter((e) => e.date === d).reduce((a, e) => a + minutesOf(e), 0) });
  return {
    days: dates.size,
    daysSoFar,
    sessions: sel.length,
    minutes,
    avg: dates.size ? Math.round(minutes / dates.size) : 0,
    longest,
    current,
    daily,
    notes: sel.map((e) => ({ date: e.date, time: e.time, minutes: minutesOf(e), text: e.plain || "" })),
  };
}
