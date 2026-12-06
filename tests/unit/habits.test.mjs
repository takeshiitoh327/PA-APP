// Checks for js/habits.js: reading notes/habits.md and the weekly record.
// The expected numbers match `scripts/log_stats.py --habits` in the
// personal-assistant repo for the same entries.

import { eq } from "../harness.mjs";
import { parseHabits, habitWeek, exerciseStats } from "../../js/habits.js";
import { parsePlan } from "../../js/plan.js";
import { parseEntryLine } from "../../js/logfmt.js";

const HABITS = `# Habits

## Targets

- week-starts: sun
- exercise-days: sun, mon, tue, wed, sat
- gym-per-week: 2
- meditation-time: 21:00
`;

const e = (date, category, hours, tags = [], plain = "") => ({ date, category, hours, tags, plain });

function check(name, fn) {
  return { name, run: fn };
}

export default [
  check("habits: targets are read from notes/habits.md; no file means no card", () => {
    eq(parseHabits(HABITS), { weekStarts: "sun", exerciseDays: ["sun", "mon", "tue", "wed", "sat"], exercisePerWeek: 0, gymPerWeek: 2, gymDays: [], meditationTime: "21:00" }, "targets");
    eq(parseHabits(null), null, "missing file");
    eq(parseHabits("# Habits\n\nnothing here\n"), null, "file without targets");
  }),
  check("habits: week runs Sunday to Saturday and counts sessions, gym, misses and meditation", () => {
    const t = parseHabits(HABITS);
    const entries = [
      e("2026-12-06", "exercise", 1, ["gym"], "重訓"),
      e("2026-12-06", "meditation", 10 / 60),
      e("2026-12-05", "meditation", 5 / 60), // previous week (Saturday)
      e("2026-12-10", "exercise", 0.5, ["run"], "跑步機"), // Thursday, a rest day
      e("2026-12-08", "work", 3),
    ];
    const w = habitWeek(entries, "2026-12-08", "2026-12-08", t);
    eq([w.start, w.end], ["2026-12-06", "2026-12-12"], "week range");
    eq(w.days.map((d) => d.weekdayZh).join(""), "日一二三四五六", "weekdays");
    eq(w.days.map((d) => d.exerciseDay), [true, true, true, true, false, false, true], "exercise days");
    eq(w.exercise, { sessions: 2, gym: 1, minutes: 90, missed: ["2026-12-07"], left: ["2026-12-08", "2026-12-09", "2026-12-12"], gymNeeded: 1, suggestGym: false }, "exercise");
    eq(w.meditation, { days: 1, daysSoFar: 2, minutes: 10, streak: 0 }, "meditation");
  }),
  check("habits: once-a-week weight training is suggested on Tuesday or Wednesday, then caught up on the next exercise day", () => {
    const t = parseHabits(HABITS.replace("- gym-per-week: 2\n", "- gym-per-week: 1\n- gym-days: tue, wed\n"));
    eq(t.gymDays, ["tue", "wed"], "preferred days");
    const gymTue = [e("2026-12-08", "exercise", 1, ["gym"], "重訓")];
    const cases = [
      ["2026-12-06", [], false, "Sunday: Tuesday is still ahead"],
      ["2026-12-07", [], false, "Monday"],
      ["2026-12-08", [], true, "Tuesday"],
      ["2026-12-09", [], true, "Wednesday, Tuesday was missed"],
      ["2026-12-09", gymTue, false, "Wednesday, already done on Tuesday"],
      ["2026-12-12", [], true, "Saturday catches up"],
      ["2026-12-12", gymTue, false, "Saturday, already done"],
      ["2026-12-10", [], false, "Thursday is a rest day"],
    ];
    for (const [today, entries, want, label] of cases) eq(habitWeek(entries, today, today, t).exercise.suggestGym, want, label);
  }),
  check("a postponed plan keeps its due date and hides the original date from its text", () => {
    const e = parseEntryLine("- 22:10 · plan · 寄報價單給 A 公司 (due 2026-12-12) (was due 2026-12-08) #clienta #moved");
    eq([e.due, e.plain, e.status], ["2026-12-12", "寄報價單給 A 公司", "open"], "due, text and status");
  }),
  check("habits: meditation streak counts back from today, or from yesterday before tonight's session", () => {
    const t = parseHabits(HABITS);
    const med = ["2026-12-04", "2026-12-05", "2026-12-06"].map((d) => e(d, "meditation", 0.1));
    eq(habitWeek(med, "2026-12-07", "2026-12-07", t).meditation.streak, 3, "today not done yet");
    eq(habitWeek(med, "2026-12-06", "2026-12-06", t).meditation.streak, 3, "today done");
    eq(habitWeek(med, "2026-12-08", "2026-12-08", t).meditation.streak, 0, "a day was missed");
  }),
  check("habits: ramp-up target from exercise-per-week; a planned week counts only its planned days", () => {
    const t = parseHabits(HABITS.replace("- gym-per-week: 2\n", "- exercise-per-week: 2\n- gym-per-week: 1\n"));
    eq(t.exercisePerWeek, 2, "exercise-per-week");
    const plan = parsePlan("# Exercise plan\n\n## 2026-12-06\n- 2026-12-08 (Tue) · gym\n- 2026-12-09 (Wed) · bike\n- 2026-12-12 (Sat) · rest\n");
    const entries = [e("2026-12-08", "exercise", 1, ["gym"], "重訓"), e("2026-12-06", "exercise", 0.5, ["badminton"], "羽球")];
    const w = habitWeek(entries, "2026-12-10", "2026-12-10", t, plan);
    eq(w.targets.sessions, 2, "weekly target");
    eq(w.days.map((d) => d.exerciseDay), [false, false, true, true, false, false, false], "planned days only");
    eq([w.exercise.sessions, w.exercise.missed, w.exercise.left], [2, ["2026-12-09"], []], "sessions, missed, left");
    const free = habitWeek(entries, "2026-12-17", "2026-12-17", t, plan);
    eq(free.days.filter((d) => d.exerciseDay).length, 5, "a week without a plan uses the exercise days");
    eq(free.targets.sessions, 2, "target without a plan");
    eq(exerciseStats(entries, plan, "2026-12-06", "2026-12-12", "2026-12-10", t).sessionTarget, 2, "week target in the stats");
    eq(habitWeek(entries, "2026-12-10", "2026-12-10", parseHabits(HABITS)).targets.sessions, 5, "no exercise-per-week: one per exercise day");
  }),
];
