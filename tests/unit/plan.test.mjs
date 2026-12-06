// Checks for js/plan.js: the weekly exercise plan file.

import { eq } from "../harness.mjs";
import { parsePlan, setWeek, PLAN_TYPES } from "../../js/plan.js";

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

export default [
  {
    name: "plan file: saving one week keeps every other week, newest first, and reads back the same",
    run() {
      for (let seed = 1; seed <= 200; seed++) {
        const r = rng(seed);
        let text = "";
        const want = new Map();
        for (let i = 0; i < 1 + Math.floor(r() * 6); i++) {
          const week = addDays("2026-10-04", 7 * Math.floor(r() * 10));
          const days = [];
          for (let k = 0; k < 7; k++) {
            if (r() < 0.5) continue;
            days.push({ date: addDays(week, k), type: PLAN_TYPES[Math.floor(r() * PLAN_TYPES.length)][0], note: r() < 0.5 ? "胸背 · 30 分" : "" });
          }
          text = setWeek(text, week, days);
          if (days.length) want.set(week, days.map((d) => [d.date, d.type, d.note.replace(/ · /g, "・")]));
          else want.delete(week);
        }
        const got = parsePlan(text);
        eq([...got.keys()], [...want.keys()].sort().reverse(), `seed ${seed}: weeks newest first`);
        for (const [w, days] of want) eq([...got.get(w)].map(([d, v]) => [d, v.type, v.note]), days.sort((a, b) => a[0].localeCompare(b[0])), `seed ${seed}: week ${w}`);
        eq(setWeek(text, "2027-01-03", []), text, `seed ${seed}: clearing a missing week changes nothing`);
      }
    },
  },
];
