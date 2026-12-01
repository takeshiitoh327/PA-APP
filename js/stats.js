// Statistics over parsed log entries; mirrors scripts/log_stats.py in
// personal-assistant so both give the same numbers.

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
}

export function resolveRange(kind, today, from, to) {
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  if (kind === "week") {
    const start = addDays(today, -dow);
    return [start, addDays(start, 6)];
  }
  if (kind === "month") {
    const start = today.slice(0, 8) + "01";
    const next = new Date(`${start}T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    return [start, addDays(next.toISOString().slice(0, 10), -1)];
  }
  if (kind === "year") return [`${today.slice(0, 4)}-01-01`, `${today.slice(0, 4)}-12-31`];
  if (kind === "custom" && from && to) return from <= to ? [from, to] : [to, from];
  return ["0000-01-01", "9999-12-31"];
}

// The range of the same length right before [start, end].
export function previousRange(kind, start, end) {
  if (kind === "month") {
    const prevEnd = addDays(start, -1);
    return [prevEnd.slice(0, 8) + "01", prevEnd];
  }
  if (kind === "year") {
    const y = parseInt(start.slice(0, 4), 10) - 1;
    return [`${y}-01-01`, `${y}-12-31`];
  }
  const len = daysBetween(start, end) + 1;
  return [addDays(start, -len), addDays(start, -1)];
}

export function streak(loggedDays, today) {
  let d = loggedDays.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (loggedDays.has(d)) {
    n++;
    d = addDays(d, -1);
  }
  return n;
}

const sortDesc = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1]);

export function summarize(days, entries, start, end, today) {
  const sel = entries.filter((e) => e.date >= start && e.date <= end);
  const hours = {};
  const counts = {};
  const metrics = {};
  const doms = {};
  let domsDays = 0;
  const tagCount = {};
  const tagHours = {};
  const hoursByDay = {};
  const sleeps = [];
  const exercise = { sessions: 0, hours: 0, byType: {} };
  for (const e of sel) {
    if (e.category === "sleep") {
      if (e.hours) sleeps.push(e);
      counts.sleep = (counts.sleep || 0) + 1;
      continue;
    }
    if (e.category === "exercise") {
      exercise.sessions++;
      exercise.hours += e.hours || 0;
      const type = e.tags.find((t) => !["done", "dropped", "moved"].includes(t)) || "other";
      exercise.byType[type] = exercise.byType[type] || { n: 0, h: 0 };
      exercise.byType[type].n++;
      exercise.byType[type].h += e.hours || 0;
    }
    counts[e.category] = (counts[e.category] || 0) + 1;
    for (const [k, v] of Object.entries(e.metrics)) {
      // Soreness levels (doms_*) are counted per muscle below, not totalled.
      if (k.startsWith("doms_")) {
        if (v > 0) doms[k.slice(5)] = (doms[k.slice(5)] || 0) + 1;
        continue;
      }
      metrics[k] = (metrics[k] || 0) + v;
    }
    if (e.tags.includes("doms")) domsDays++;
    for (const t of e.category === "exercise" ? [] : e.tags) {
      if (t === "done" || t === "dropped" || t === "moved") continue;
      tagCount[t] = (tagCount[t] || 0) + 1;
      tagHours[t] = (tagHours[t] || 0) + (e.hours || 0);
    }
    if (e.hours !== null) {
      hours[e.category] = (hours[e.category] || 0) + e.hours;
      hoursByDay[e.date] = hoursByDay[e.date] || {};
      hoursByDay[e.date][e.category] = (hoursByDay[e.date][e.category] || 0) + e.hours;
    }
  }
  const plans = entries.filter((e) => e.category === "plan" && e.due && e.due >= start && e.due <= end);
  const moods = [...days.values()].filter((d) => d.date >= start && d.date <= end && d.mood !== null);
  const spanEnd = end < today ? end : today;
  return {
    start,
    end,
    entries: sel.length,
    daysLogged: new Set(sel.map((e) => e.date)).size,
    daysSoFar: start === "0000-01-01" ? null : Math.max(0, daysBetween(start, spanEnd) + 1),
    streak: streak(new Set(entries.map((e) => e.date)), today),
    totalHours: Object.values(hours).reduce((a, b) => a + b, 0),
    hours: sortDesc(hours),
    counts: sortDesc(counts),
    tags: sortDesc(tagCount)
      .slice(0, 12)
      .map(([t, n]) => [t, n, tagHours[t]]),
    metrics: Object.entries(metrics).sort(),
    moodAvg: moods.length ? moods.reduce((a, d) => a + d.mood, 0) / moods.length : null,
    moodDays: moods.length,
    hoursByDay,
    sleep: sleeps.length
      ? {
          nights: sleeps.length,
          avg: sleeps.reduce((a, e) => a + e.hours, 0) / sleeps.length,
          avgBedtime: avgClock(sleeps.map((e) => e.time)),
          // 1 佳, 2 普通, 3 差
          quality: sleeps.reduce((q, e) => {
            const v = e.metrics && e.metrics.sleep_q;
            if (v) q[String(v)] = (q[String(v)] || 0) + 1;
            return q;
          }, {}),
          rated: sleeps.filter((e) => e.metrics && e.metrics.sleep_q).length,
        }
      : null,
    exercise,
    doms: { days: domsDays, byMuscle: Object.entries(doms).sort((a, b) => b[1] - a[1]) },
    commitments: {
      due: plans.length,
      done: plans.filter((e) => e.status === "done").length,
      dropped: plans.filter((e) => e.status === "dropped").length,
      open: plans.filter((e) => e.status === "open" && e.due <= today).length,
    },
  };
}

// Average of clock times around midnight: 23:30 and 00:30 average to 00:00.
export function avgClock(times) {
  const mins = times.map((t) => {
    const [h, m] = t.split(":").map(Number);
    return (h < 12 ? h + 24 : h) * 60 + m;
  });
  const avg = Math.round(mins.reduce((a, b) => a + b, 0) / mins.length) % (24 * 60);
  return `${String(Math.floor(avg / 60)).padStart(2, "0")}:${String(avg % 60).padStart(2, "0")}`;
}

export function openCommitments(entries, by) {
  return entries
    .filter((e) => e.category === "plan" && e.status === "open" && e.due && e.due <= by)
    .sort((a, b) => a.due.localeCompare(b.due));
}

// Hours per project and phase. Repairs (#repair) and sleep are left out.
export function projectSummary(entries, start, end, phases) {
  const keys = phases.map(([k]) => k);
  const projects = new Map();
  let untracked = 0;
  let untrackedCount = 0;
  const untrackedEntries = [];
  for (const e of entries) {
    if (e.date < start || e.date > end || !e.hours) continue;
    if (e.category === "sleep" || e.tags.includes("repair")) continue;
    if (!e.project) {
      if (e.category === "work") {
        untracked += e.hours;
        untrackedCount++;
        untrackedEntries.push(e);
      }
      continue;
    }
    const p = projects.get(e.project) || { name: e.project, hours: 0, personHours: 0, phases: {}, personPhases: {}, first: e.date, last: e.date, entries: [] };
    const phase = keys.find((k) => e.tags.includes(k)) || "other";
    const crew = Math.max(1, Math.round((e.metrics && e.metrics.crew) || 1));
    p.hours += e.hours;
    p.personHours += e.hours * crew;
    p.phases[phase] = (p.phases[phase] || 0) + e.hours;
    p.personPhases[phase] = (p.personPhases[phase] || 0) + e.hours * crew;
    if (e.date < p.first) p.first = e.date;
    if (e.date > p.last) p.last = e.date;
    p.entries.push({ ...e, phase });
    projects.set(e.project, p);
  }
  const list = [...projects.values()].sort((a, b) => b.last.localeCompare(a.last) || b.hours - a.hours);
  for (const p of list) p.entries.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  untrackedEntries.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  return { list, total: list.reduce((a, p) => a + p.hours, 0), untracked, untrackedCount, untrackedEntries };
}

// Sleep per wake-up date: total hours, and the bedtime, wake time and
// quality of the longest sleep that day (naps add to the total only).
export function sleepNights(entries) {
  const out = new Map();
  for (const e of entries) {
    if (e.category !== "sleep" || !e.hours) continue;
    const n = out.get(e.date) || { date: e.date, hours: 0, main: null };
    n.hours += e.hours;
    if (!n.main || e.hours > n.main.hours) n.main = e;
    out.set(e.date, n);
  }
  for (const n of out.values()) {
    const [h, m] = n.main.time.split(":").map(Number);
    const w = Math.round(h * 60 + m + n.main.hours * 60) % (24 * 60);
    n.bed = n.main.time;
    n.wake = `${String(Math.floor(w / 60)).padStart(2, "0")}:${String(w % 60).padStart(2, "0")}`;
    n.q = n.main.metrics && n.main.metrics.sleep_q ? String(n.main.metrics.sleep_q) : "";
    delete n.main;
  }
  return out;
}

// Average sleep over the nights recorded in [start, end].
export function sleepSummary(nights, start, end) {
  const sel = [...nights.values()].filter((n) => n.date >= start && n.date <= end);
  if (!sel.length) return null;
  const quality = {};
  for (const n of sel) if (n.q) quality[n.q] = (quality[n.q] || 0) + 1;
  return {
    nights: sel.length,
    avg: sel.reduce((a, n) => a + n.hours, 0) / sel.length,
    avgBed: avgClock(sel.map((n) => n.bed)),
    avgWake: avgClock(sel.map((n) => n.wake)),
    quality,
  };
}

// Exercise sessions grouped by date: [{type, hours, text}].
export function exerciseDays(entries) {
  const out = new Map();
  for (const e of entries) {
    if (e.category !== "exercise") continue;
    const type = e.tags.find((t) => !["done", "dropped", "moved"].includes(t)) || "other";
    if (!out.has(e.date)) out.set(e.date, []);
    out.get(e.date).push({ type, hours: e.hours || 0, time: e.time });
  }
  for (const list of out.values()) list.sort((a, b) => a.time.localeCompare(b.time));
  return out;
}
