// Weekly exercise and meditation targets from notes/habits.md in the
// personal-assistant repo, and the record for one week. Mirrors
// `scripts/log_stats.py --habits` there so both report the same numbers.
//
// The machine lines in notes/habits.md look like:
//   - week-starts: sun
//   - exercise-days: sun, mon, tue, wed, sat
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
  const t = { weekStarts: "sun", exerciseDays: [], gymPerWeek: 0, gymDays: [], meditationTime: null };
  for (const raw of text.split("\n")) {
    const m = /^- (week-starts|exercise-days|gym-per-week|gym-days|meditation-time): (.+)$/.exec(raw.trim());
    if (!m) continue;
    const v = m[2].trim();
    if (m[1] === "week-starts") t.weekStarts = v.toLowerCase().slice(0, 3);
    else if (m[1] === "exercise-days" || m[1] === "gym-days") t[m[1] === "gym-days" ? "gymDays" : "exerciseDays"] = v.split(",").map((d) => d.trim().toLowerCase().slice(0, 3)).filter((d) => KEYS.includes(d));
    else if (m[1] === "gym-per-week") t.gymPerWeek = parseInt(v, 10) || 0;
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

export function habitWeek(entries, ref, today, targets) {
  const start = weekStart(ref, targets);
  const planned = new Set(targets.exerciseDays);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    const ex = entries.filter((e) => e.date === date && e.category === "exercise");
    const med = entries.filter((e) => e.date === date && e.category === "meditation");
    days.push({
      date,
      key: dayKey(date),
      weekdayZh: ZH[dayKey(date)],
      exerciseDay: planned.has(dayKey(date)),
      status: date < today ? "past" : date === today ? "today" : "future",
      exercise: ex.map((e) => ({ type: firstTag(e), minutes: Math.round((e.hours || 0) * 60), plain: e.plain || "" })),
      gym: ex.some((e) => e.tags.includes("gym")),
      meditationMinutes: Math.round(med.reduce((a, e) => a + (e.hours || 0) * 60, 0)),
      meditated: med.length > 0,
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
    targets: { sessions: planned.size, gym: targets.gymPerWeek, meditationTime: targets.meditationTime },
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
  };
}
