// End-to-end checks: drive the real app in Chromium the way the user does on
// the phone, then check what was written to the (fake) GitHub repo.

import { start, assert, eq, lineDiff, FIXTURES } from "../harness.mjs";
import { EXERCISES, EXERCISE_PRESETS } from "../../js/logfmt.js";

const LOG = "logs/2026-11.md";
const REPAIRS = "field/repairs/2026-11.md";

// Runs fn with a fresh app and fails on any page error the check did not expect.
let FILES = FIXTURES; // the files the running flow started with

function flow(name, fn, opts) {
  return {
    name,
    async run(ctx) {
      FILES = (opts && opts.files) || FIXTURES;
      const app = await start(opts);
      try {
        await fn(app);
        assert(!app.errors.length, `page errors:\n    ${app.errors.join("\n    ")}`);
      } catch (e) {
        await app.page.screenshot({ path: ctx.shot(name) }).catch(() => {});
        throw e;
      } finally {
        await app.close();
      }
    },
  };
}

async function waitPuts(app, n) {
  for (let i = 0; i < 80 && app.gh.puts.length < n; i++) await app.page.waitForTimeout(100);
  assert(app.gh.puts.length >= n, `expected ${n} write(s) to GitHub, got ${app.gh.puts.length}`);
}

export default [
  flow("every page opens without errors", async (app) => {
    const pages = [
      ["#/today", "#view"],
      ["#/log/2026-11-03", ".entry"],
      ["#/stats", "#view"],
      ["#/projects", "#view"],
      ["#/repairs", ".repair"],
      ["#/doms", "polygon.m"],
      ["#/health", "#view"],
      ["#/habits/exercise", "#plan-form"],
      ["#/habits/meditation", "#practice-form"],
      ["#/habits/reading", "#practice-form"],
      ["#/weekly", "#sec-weekly"],
      ["#/outbox", "#view"],
      ["#/settings", "#view"],
    ];
    for (const [hash, sel] of pages) {
      await app.goto(hash);
      await app.page.waitForSelector(sel, { timeout: 8000 });
      await app.page.waitForTimeout(300);
      const t = await app.page.locator("#view").innerText();
      assert(t.trim().length > 0, `${hash} is empty`);
      assert(!/undefined|NaN|\[object Object\]/.test(t), `${hash} shows undefined/NaN:\n${t.slice(0, 400)}`);
    }
    await app.goto("#/doms");
    await app.page.waitForSelector("polygon.m");
    eq(
      await app.page.$$eval('.body-map[data-side="front"] .side-tag', (ts) => ts.map((t) => t.textContent).join("")),
      "右左",
      "front map: 右 on the left, 左 on the right (mirror view)"
    );
    eq(await app.page.$$eval('.body-map[data-side="back"] .side-tag', (ts) => ts.length), 0, "back map has no side tags");
    eq(app.gh.puts.length, 0, "opening pages must not write anything");
  }),

  flow("switching pages quickly: the slower earlier page does not draw over the new one", async (app) => {
    // Slow GitHub down so #/today is still loading when the user taps 日誌.
    await app.page.route("https://api.github.com/**", async (rt) => {
      await new Promise((r) => setTimeout(r, 400));
      return rt.fallback();
    });
    await app.goto("#/today");
    await app.page.waitForTimeout(100);
    await app.page.evaluate(() => (location.hash = "#/log/2026-11-03"));
    await app.page.waitForSelector("#entry-form", { timeout: 8000 });
    await app.page.waitForTimeout(2500);
    assert(await app.page.locator("#entry-form").count(), "the today page replaced the log page after it");
  }),

  flow(
    "closed projects drop out of the log form's suggestions but keep their hours",
    async (app) => {
      await app.goto("#/log/2026-11-04");
      await app.page.waitForSelector("#entry-form");
      const chips = await app.page.locator("#recent-chips .chip").allTextContents();
      assert(chips.length && !chips.some((c) => c.includes("測試專案A")), `recent work still offers the closed project: ${chips}`);
      assert(chips.some((c) => c.includes("測試專案B")), `open project missing from recent work: ${chips}`);
      eq(await app.page.locator("#project-names option").evaluateAll((o) => o.map((x) => x.value)), ["測試專案B"], "project list offers only open projects");

      await app.goto("#/projects");
      await app.page.locator("[data-prange=all]").click();
      await app.page.waitForSelector(".card.project h2");
      const heads = (await app.page.locator(".card.project h2").allTextContents()).filter((h) => h !== "未歸類的工作");
      eq(heads, ["測試專案B", "測試專案A已結案 11/24"], "closed project listed last with its badge");
      assert((await app.page.locator(".card.project", { hasText: "測試專案A" }).locator(".project-total").innerText()).trim() !== "", "closed project keeps its hours");
    },
    {
      files: {
        ...FIXTURES,
        "logs/2026-11.md": FIXTURES["logs/2026-11.md"] + "- 19:00 · work · 1h · 程式 @測試專案B #program\n",
        "projects/status.md": "# Project status\n\n- 測試專案A · closed 2026-11-24\n",
      },
    }
  ),

  flow("結案 and 重新開啟 buttons write projects/status.md and update the suggestions", async (app) => {
    app.page.on("dialog", (d) => d.accept());
    await app.goto("#/projects");
    await app.page.locator("[data-prange=all]").click();
    await app.page.waitForSelector("[data-project-status='測試專案A']");
    eq(app.gh.files["projects/status.md"], undefined, "no status file before");
    await app.page.click("[data-project-status='測試專案A']");
    await waitPuts(app, 1);
    const st = app.gh.files["projects/status.md"];
    assert(st.startsWith("# Project status\n") && st.endsWith("\n- 測試專案A · closed 2026-11-04\n"), `new status file:\n${st}`);
    await app.page.waitForSelector(".card.project:has-text('測試專案A') .pill.closed");

    await app.goto("#/log/2026-11-04");
    await app.page.waitForSelector("#entry-form");
    eq(await app.page.locator("#project-names option").count(), 0, "closed project left the project list");

    await app.goto("#/projects");
    await app.page.locator("[data-prange=all]").click();
    await app.page.click("[data-project-status='測試專案A'][data-open]");
    await waitPuts(app, 2);
    assert(!app.gh.files["projects/status.md"].includes("測試專案A"), "reopen removes the line");
    await app.page.waitForSelector("[data-project-status='測試專案A']:not([data-open])");
    eq(await app.page.locator(".pill.closed").count(), 0, "badge gone after reopening");
  }),

  flow("work entry from the form is written in the log format", async (app) => {
    await app.goto("#/log/2026-11-04");
    await app.page.waitForSelector("#entry-form");
    const f = app.page.locator("#entry-form");
    await f.locator("[name=start]").fill("13:00");
    await f.locator("[name=end]").fill("15:30");
    await f.locator("[name=text]").fill("程式修改");
    await f.locator("[name=project]").fill("測試專案A");
    await app.page.click("#save-btn");
    await waitPuts(app, 1);
    const before = FIXTURES[LOG];
    const d = lineDiff(before, app.gh.files[LOG]);
    eq(d.removed, [], "nothing else in the file may change");
    eq(d.added.length, 1, "exactly one new line");
    assert(/^- 13:00 · work · 2h30m · 程式修改 @測試專案A/.test(d.added[0]), `line format: ${d.added[0]}`);
    const lines = app.gh.files[LOG].split("\n");
    assert(lines.indexOf(d.added[0]) > lines.findIndex((l) => l.startsWith("- 08:00")), "entry sorted after 08:00");
    await app.page.waitForSelector(".entry:has-text('程式修改')");
  }),

  flow("every exercise type saves with its tag", async (app) => {
    for (const [tag, label] of EXERCISES) {
      await app.goto("#/log/2026-11-04");
      await app.page.waitForSelector("[data-quick=exercise]");
      await app.page.click("[data-quick=exercise]");
      await app.page.click(`[data-ex=${tag}]`);
      if (tag === "other") await app.page.fill("#exercise-form [name=other]", "爬山");
      await app.page.click("#exercise-form button[type=submit]");
      await app.page.waitForSelector(`.entry:has-text('${tag === "other" ? "爬山" : label}')`, { timeout: 8000 });
      assert(app.gh.files[LOG].includes(`· exercise · 30m · ${tag === "other" ? "爬山" : label} #${tag}`), `exercise line for ${tag}`);
    }
  }),

  flow("treadmill and exercise bike save as run and bike with the machine's name", async (app) => {
    for (const [tag, name] of EXERCISE_PRESETS) {
      await app.goto("#/log/2026-11-04");
      await app.page.waitForSelector("[data-quick=exercise]");
      await app.page.click("[data-quick=exercise]");
      await app.page.click(`[data-name=${name}]`);
      await app.page.click("#exercise-form button[type=submit]");
      await app.page.waitForSelector(`.entry:has-text('${name}')`, { timeout: 8000 });
      assert(app.gh.files[LOG].includes(`· exercise · 30m · ${name} #${tag}`), `exercise line for ${name}`);
    }
  }),

  flow("meditation: saving directly and with the timer writes a meditation entry", async (app) => {
    await app.goto("#/log/2026-11-04");
    await app.page.waitForSelector("[data-quick=meditation]");
    await app.page.click("[data-quick=meditation]");
    await app.page.fill("#meditation-form [name=start]", "21:00");
    const before = app.gh.files[LOG];
    await app.page.click("#meditation-form button[type=submit]");
    await waitPuts(app, 1);
    eq(lineDiff(before, app.gh.files[LOG]), { added: ["- 21:00 · meditation · 10m · 冥想"], removed: [] }, "10 minutes is the default");

    // The timer: the clock is pinned, so stopping right away records the 1-minute minimum.
    await app.page.waitForSelector("[data-quick=meditation]");
    await app.page.click("[data-quick=meditation]");
    await app.page.click("[data-med='5']");
    await app.page.click("#med-start");
    assert(await app.page.locator("#med-timer").isVisible(), "timer is shown");
    eq(await app.page.locator("#med-clock").innerText(), "5:00", "countdown starts at the chosen length");
    const mid = app.gh.files[LOG];
    await app.page.click("#med-stop");
    await waitPuts(app, 2);
    eq(lineDiff(mid, app.gh.files[LOG]), { added: ["- 20:00 · meditation · 1m · 冥想"], removed: [] }, "stopped timer records its start and at least one minute");
  }),

  flow(
    "today: weekly exercise, meditation and reading card follows notes/habits.md and opens the meditation form",
    async (app) => {
      await app.goto("#/today");
      await app.page.waitForSelector("#sec-habits");
      const card = app.page.locator("#sec-habits");
      eq(await card.locator(".hh").allTextContents(), ["日", "一", "二", "三", "四", "五", "六"], "week starts on Sunday");
      eq((await card.locator("h2").innerText()).replace(/\s+/g, " ").trim(), "運動・冥想・閱讀 11/1–11/7", "week range");
      const cells = await card.locator(".hb").evaluateAll((els) => els.map((el) => el.className.replace("hb ", "")));
      eq(cells.slice(0, 7), ["miss", "miss", "on", "todo", "rest", "rest", "todo"], "exercise row");
      eq(cells.slice(7, 14), ["miss", "miss", "on", "todo", "todo", "todo", "todo"], "meditation row");
      eq(cells.slice(14), ["rest", "rest", "on read", "todo", "todo", "todo", "todo"], "reading row: no target, so no misses");
      const text = (await card.innerText()).replace(/\s+/g, " ");
      assert(text.includes("運動 1/5（重訓 0/2）・冥想 1/3 天・閱讀 1 天（20 分）"), `totals:\n${text}`);
      assert(text.includes("今天運動日，建議重訓（本週還差 2 次）・21:00 冥想"), `hints:\n${text}`);
      await card.locator("a[href='#/habits/meditation']").click();
      await app.page.waitForSelector("#practice-form", { timeout: 8000 });
      eq(app.gh.puts.length, 0, "the card must not write anything");
    },
    {
      files: {
        ...FIXTURES,
        "notes/habits.md": "# Habits\n\n- week-starts: sun\n- exercise-days: sun, mon, tue, wed, sat\n- gym-per-week: 2\n- meditation-time: 21:00\n",
        "logs/2026-11.md": FIXTURES["logs/2026-11.md"].replace("- 18:30 · exercise", "- 06:00 · meditation · 10m · 冥想\n- 07:00 · reading · 20m · 讀書\n- 18:30 · exercise"),
      },
    }
  ),

  flow("settings: lists the pushes this phone received, newest first, in Asia/Taipei time", async (app) => {
    await app.goto("#/settings");
    await app.page.waitForSelector("#push-log");
    await app.page.waitForFunction(() => !document.querySelector("#push-log").textContent.includes("讀取中"));
    assert((await app.page.locator("#push-log").innerText()).includes("還沒有收到推播"), "empty log");
    await app.page.evaluate(async () => {
      const c = await caches.open("pa-push-log");
      const list = [
        { at: "2026-12-26T12:48:00Z", title: "🔔 測試通知", shown: true },
        { at: "2026-12-25T23:41:00Z", title: "🌅 晨報 2026-12-26", shown: false, error: "no permission" },
      ];
      await c.put("./__push-log__.json", new Response(JSON.stringify(list)));
    });
    await app.goto("#/today");
    await app.goto("#/settings");
    await app.page.waitForFunction(() => document.querySelectorAll("#push-log li").length === 2);
    const rows = await app.page.locator("#push-log li").allInnerTexts();
    eq(rows[0].replace(/\s+/g, " "), "12/26 20:48 🔔 測試通知", "newest first, Taipei time");
    assert(rows[1].includes("12/26 07:41") && rows[1].includes("沒有顯示（no permission）"), `not shown:\n${rows[1]}`);
    await app.page.waitForFunction(() => document.getElementById("storage-status").textContent.startsWith("儲存："));
    const marks = await app.page.locator("#storage-marks").innerText();
    assert(/^儲存標記（建立時間）：Cache .+・IndexedDB .+・localStorage .+/.test(marks) && !marks.includes("讀不到"), `marks:\n${marks}`);
    // Cache Storage cleared: the IndexedDB copy still lists the pushes, and only the Cache marker is new.
    await app.page.evaluate(async () => {
      await caches.delete("pa-push-log");
      const db = await new Promise((r) => {
        const q = indexedDB.open("pa-diag", 1);
        q.onsuccess = () => r(q.result);
      });
      await new Promise((r) => {
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put([{ at: "2026-12-29T12:35:00Z", title: "🌙 晚上回顧 2026-12-29", shown: true }], "push-log");
        tx.objectStore("kv").put("2026-12-01T00:00:00Z", "mark");
        tx.oncomplete = r;
      });
    });
    await app.goto("#/today");
    await app.goto("#/settings");
    await app.page.waitForFunction(() => document.querySelectorAll("#push-log li").length === 1 && !document.querySelector("#push-log li.muted"));
    eq((await app.page.locator("#push-log li").innerText()).replace(/\s+/g, " "), "12/29 20:35 🌙 晚上回顧 2026-12-29", "IndexedDB copy");
    await app.page.waitForFunction(() => document.getElementById("storage-marks").textContent.includes("IndexedDB 12/1 08:00"));
    const m2 = await app.page.locator("#storage-marks").innerText();
    assert(/Cache [^・]*（剛建立）/.test(m2) && !/IndexedDB [^・]*（剛建立）/.test(m2), `only Cache is new:\n${m2}`);
    eq(app.gh.puts.length, 0, "the log stays on the phone");
  }),

  flow("today: no habits card without notes/habits.md", async (app) => {
    await app.goto("#/today");
    await app.page.waitForSelector("#sec-log");
    await app.page.waitForTimeout(300);
    eq(await app.page.locator("#sec-habits").count(), 0, "card hidden");
  }),

  flow(
    "weekly: the newest review opens, older ones are a tap away",
    async (app) => {
      await app.goto("#/weekly");
      await app.page.waitForSelector("#sec-weekly li");
      eq(await app.page.locator(".datenav strong").innerText(), "2026 年 11/1（日）", "newest review");
      eq(await app.page.locator("#sec-weekly li").innerText(), "運動 4/5", "newest review's content");
      assert(await app.page.locator("nav.tabs a.active[data-tab=today]").count(), "today tab stays highlighted");
      eq(await app.page.locator("a[aria-label=下一週]").count(), 0, "nothing newer");
      await app.page.click("a[aria-label=上一週]");
      await app.page.waitForSelector("#sec-weekly li:has-text('運動 3/5')");
      assert(await app.page.locator("a.pill:has-text('最新一週')").count(), "link back to the newest");
      eq(await app.page.locator("a[aria-label=上一週]").count(), 0, "no older review");
      await app.goto("#/weekly/2026-10-11");
      await app.page.waitForSelector("text=這週沒有每週回顧");
    },
    {
      files: {
        ...FIXTURES,
        "weekly/README.md": "# Weekly reviews\n",
        "weekly/2026-10-25.md": "# 每週回顧 — 10/18–10/24\n\n## 運動・冥想\n- 運動 3/5\n",
        "weekly/2026-11-01.md": "# 每週回顧 — 10/25–10/31\n\n## 運動・冥想\n- 運動 4/5\n",
      },
    }
  ),

  flow(
    "habits: exercise week plan is saved to notes/exercise-plan.md and compared with the log",
    async (app) => {
      await app.goto("#/habits/exercise");
      await app.page.waitForSelector("#plan-form");
      eq((await app.page.locator("#period-label").innerText()).trim(), "2026 年 11/1–11/7", "week runs Sunday to Saturday");
      eq(await app.page.locator(".plan-row").evaluateAll((rs) => rs.map((r) => r.dataset.date)), ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07"], "rows");
      eq(await app.page.locator(".plan-row.exday").count(), 5, "exercise days are shaded");
      assert((await app.page.locator(".plan-row[data-date='2026-11-03'] .plan-actual").innerText()).includes("跑步"), "logged exercise shows next to the plan");
      // Copy last week's plan, change one day, save.
      await app.page.click("#plan-copy");
      eq(await app.page.locator(".plan-row[data-date='2026-11-03'] select").inputValue(), "gym", "copied from last Tuesday");
      await app.page.selectOption(".plan-row[data-date='2026-11-07'] select", "badminton");
      await app.page.fill(".plan-row[data-date='2026-11-07'] [name=note]", "和朋友");
      await app.page.click("#plan-form button[type=submit]");
      await waitPuts(app, 1);
      eq(
        app.gh.files["notes/exercise-plan.md"].split("\n").filter((l) => /^(## |- )/.test(l)),
        ["## 2026-11-01", "- 2026-11-03 (Tue) · gym · 胸背", "- 2026-11-07 (Sat) · badminton · 和朋友", "## 2026-10-25", "- 2026-10-27 (Tue) · gym · 胸背"],
        "new week written newest first, last week kept"
      );
      await app.page.waitForSelector(".plan-row[data-date='2026-11-07'] select");
      eq(await app.page.locator(".plan-row[data-date='2026-11-07'] select").inputValue(), "badminton", "saved plan shows after reload");
      const tiles = (await app.page.locator(".tile").allInnerTexts()).map((s) => s.replace(/\s+/g, " "));
      assert(tiles[0].includes("1 / 目標 5 天"), `days tile: ${tiles[0]}`);
      // Tuesday is past and has exercise logged; Saturday is still ahead.
      assert(tiles[1].includes("1/1") && tiles[1].includes("100%"), `plan tile: ${tiles[1]}`);
    },
    {
      files: {
        ...FIXTURES,
        "notes/habits.md": "- week-starts: sun\n- exercise-days: sun, mon, tue, wed, sat\n- gym-per-week: 1\n- gym-days: tue, wed\n",
        "notes/exercise-plan.md": "# Exercise plan\n\n## 2026-10-25\n- 2026-10-27 (Tue) · gym · 胸背\n",
      },
    }
  ),

  flow("habits: month shows the exercise calendar, quarter the weekly table", async (app) => {
    await app.goto("#/habits/exercise");
    await app.page.waitForSelector("#plan-form");
    await app.page.click("[data-period=month]");
    await app.page.waitForSelector(".gym-cal");
    eq((await app.page.locator("#period-label").innerText()).trim(), "2026 年 11 月", "month label");
    eq(await app.page.locator(".gym-cal-day.on .gym-cal-n").allTextContents(), ["3"], "days with exercise are marked");
    await app.page.click("[data-shift='-1']");
    await app.page.waitForSelector("text=2026 年 10 月");
    assert(await app.page.locator("button.pill:has-text('回到本月')").count(), "link back to this month");
    await app.page.click("[data-period=quarter]");
    await app.page.waitForSelector(".week-table");
    eq((await app.page.locator("#period-label").innerText()).trim(), "2026 年第 4 季（10–12 月）", "quarter label");
    eq(await app.page.locator(".week-table tbody tr").count(), 14, "one row per week of the quarter");
    eq(app.gh.puts.length, 0, "viewing must not write anything");
  }),

  flow("habits: meditation and reading save what was done today and count it", async (app) => {
    await app.goto("#/habits/meditation");
    await app.page.waitForSelector("#practice-form");
    await app.page.fill("#practice-form [name=text]", "呼吸練習，專注在腹部");
    await app.page.click("[data-min='5']");
    let before = app.gh.files[LOG];
    await app.page.click("#practice-form button[type=submit]");
    await waitPuts(app, 1);
    eq(lineDiff(before, app.gh.files[LOG]).added, ["- 20:00 · meditation · 5m · 呼吸練習，專注在腹部"], "meditation line");
    await app.page.waitForSelector(".practice-notes li:has-text('呼吸練習')");
    let tiles = (await app.page.locator(".tile").allInnerTexts()).map((s) => s.replace(/\s+/g, " "));
    assert(tiles[0].includes("1 / 4 天"), `days tile: ${tiles[0]}`);

    await app.goto("#/habits/reading");
    await app.page.waitForSelector("#practice-form");
    await app.page.fill("#practice-form [name=text]", "《測試書》第一章");
    before = app.gh.files[LOG];
    await app.page.click("#practice-form button[type=submit]");
    await waitPuts(app, 2);
    eq(lineDiff(before, app.gh.files[LOG]).added, ["- 20:00 · reading · 30m · 《測試書》第一章"], "reading line, 30 minutes by default");
    await app.page.click("[data-period=quarter]");
    await app.page.waitForSelector(".practice-notes li:has-text('測試書')");
    tiles = (await app.page.locator(".tile").allInnerTexts()).map((s) => s.replace(/\s+/g, " "));
    assert(tiles[1].includes("30 分") && tiles[1].includes("1 次"), `total tile: ${tiles[1]}`);
  }),

  flow("repair: add, edit in place, move to another month, cancel", async (app) => {
    await app.goto("#/repairs/2026-11-04");
    await app.page.waitForSelector("#repair-form");
    await app.page.fill("#repair-form input[name=direct]", "測試公司乙");
    await app.page.fill("#repair-form input[name=machine]", "沖床");
    await app.page.fill("#repair-form input[name=fix]", "換繼電器");
    await app.page.click("#repair-form button[type=submit]");
    await waitPuts(app, 1);
    let heads = app.gh.files[REPAIRS].split("\n").filter((l) => l.startsWith("## "));
    eq(heads, ["## 2026-11-02 · 測試公司甲 · 測試機台", "## 2026-11-04 · 測試公司乙 · 沖床"], "records after add");

    await app.goto("#/repairs");
    await app.page.waitForSelector(".repair [data-edit]");
    const n = app.gh.puts.length;
    const before = app.gh.files[REPAIRS];
    await app.page.locator(".repair", { hasText: "測試公司甲" }).locator("[data-edit]").click();
    const f = app.page.locator(".repair.editing form");
    await f.waitFor(); // the form opens after the day's log is read
    eq(await f.locator("[name=fix]").evaluateAll((e) => e.map((x) => x.value)), ["更換繼電器", "調整參數"], "edit form prefills each fix item");
    await f.locator("[name=symptom]").fill("測試現象");
    await f.locator("button[type=submit]").click();
    await waitPuts(app, n + 1);
    eq(lineDiff(before, app.gh.files[REPAIRS]), { added: ["- 現象：測試現象"], removed: [] }, "edit is a minimal diff");

    await app.page.waitForSelector(".repair [data-edit]");
    await app.page.locator(".repair", { hasText: "測試公司甲" }).locator("[data-edit]").click();
    await app.page.locator(".repair.editing [name=date]").fill("2026-10-30");
    await app.page.locator(".repair.editing button[type=submit]").click();
    await waitPuts(app, n + 3);
    heads = app.gh.files[REPAIRS].split("\n").filter((l) => l.startsWith("## "));
    eq(heads, ["## 2026-11-04 · 測試公司乙 · 沖床"], "moved record left November");
    assert(app.gh.files["field/repairs/2026-10.md"].includes("## 2026-10-30 · 測試公司甲 · 測試機台\n- 直接客戶：測試公司甲"), "moved record is in October");

    await app.page.waitForSelector(".repair [data-edit]");
    await app.page.locator(".repair [data-edit]").first().click();
    await app.page.locator("[data-cancel]").click();
    eq(await app.page.locator(".repair.editing").count(), 0, "cancel closes the edit form");
    eq(app.gh.puts.length, n + 3, "cancel writes nothing");
  }),

  flow(
    "repair edit shows the log entry's time and changing it updates that entry",
    async (app) => {
      const D = "https://drive.google.com/drive/folders/abc";
      await app.goto("#/repairs");
      await app.page.locator(".repair", { hasText: "測試公司甲" }).locator("[data-edit]").click();
      const f = app.page.locator(".repair.editing form");
      await f.waitFor();
      eq([await f.locator("[name=start]").inputValue(), await f.locator("[name=end]").inputValue()], ["13:10", "14:20"], "prefilled from the log entry");
      await f.locator("[name=start]").fill("13:00");
      await f.locator("[name=end]").fill("15:30");
      await f.locator("button[type=submit]").click();
      await waitPuts(app, 2);
      const d = lineDiff(FILES["logs/2026-11.md"], app.gh.files["logs/2026-11.md"]);
      eq(d, {
        added: [`- 13:00 · work · 2h30m · 機台維修（測試公司甲）：更換繼電器 ${D} #測試公司甲 #repair`],
        removed: [`- 13:10 · work · 1h10m · 機台維修（測試公司甲）：更換繼電器 ${D} #測試公司甲 #repair`],
      }, "only the time and length of the log entry change");
      eq(lineDiff(FILES["field/repairs/2026-11.md"], app.gh.files["field/repairs/2026-11.md"]), { added: [], removed: [] }, "repair record unchanged");

      // Moving the repair to another day moves its log entry too.
      await app.page.waitForSelector(".repair [data-edit]");
      await app.page.locator(".repair", { hasText: "測試公司甲" }).locator("[data-edit]").click();
      await app.page.locator(".repair.editing [name=date]").fill("2026-11-03");
      await app.page.locator(".repair.editing button[type=submit]").click();
      await waitPuts(app, 4);
      const log = app.gh.files["logs/2026-11.md"];
      const day3 = log.split("## 2026-11-03")[1].split("## 2026-11-04")[0];
      assert(day3.includes("- 13:00 · work · 2h30m · 機台維修（測試公司甲）"), `entry moved to 11/03:\n${day3}`);
      assert(!log.split("## 2026-11-03")[0].includes("機台維修"), "entry left 11/02");
    },
    {
      files: {
        ...FIXTURES,
        "logs/2026-11.md": FIXTURES["logs/2026-11.md"].replace(
          "## 2026-11-03",
          "## 2026-11-02 (Mon)\n- 13:10 · work · 1h10m · 機台維修（測試公司甲）：更換繼電器 https://drive.google.com/drive/folders/abc #測試公司甲 #repair\n\n## 2026-11-03"
        ),
        "field/repairs/2026-11.md": FIXTURES["field/repairs/2026-11.md"].replace("- 維修內容：", "- 資料夾：https://drive.google.com/drive/folders/abc\n- 維修內容："),
      },
    }
  ),

  flow(
    "repair edit rewrites its log entry's text when the repair, owner or folder changes",
    async (app) => {
      await app.goto("#/repairs");
      await app.page.locator(".repair", { hasText: "測試公司甲" }).locator("[data-edit]").click();
      const f = app.page.locator(".repair.editing form");
      await f.waitFor();
      await f.locator(".check-row:has([name=owner]) input[type=text]").fill("測試業主");
      await f.locator("[name=fix]").first().fill("更換電磁閥");
      await f.locator("[name=folder]").fill("https://drive.google.com/drive/folders/new");
      await f.locator("button[type=submit]").click();
      await waitPuts(app, 2);
      eq(lineDiff(FILES["logs/2026-11.md"], app.gh.files["logs/2026-11.md"]), {
        added: ["- 13:10 · work · 1h10m · 測試業主測試機台維修（測試公司甲）：更換電磁閥；調整參數 https://drive.google.com/drive/folders/new #測試公司甲 #測試業主 #repair #urgent [km=3]"],
        removed: ["- 13:10 · work · 1h10m · 測試機台維修（測試公司甲）：更換繼電器 https://drive.google.com/drive/folders/abc #測試公司甲 #repair #urgent [km=3]"],
      }, "text, owner tag and folder follow the repair; time, other tags and metrics stay");
    },
    {
      files: {
        ...FIXTURES,
        "logs/2026-11.md": FIXTURES["logs/2026-11.md"].replace(
          "## 2026-11-03",
          "## 2026-11-02 (Mon)\n- 13:10 · work · 1h10m · 測試機台維修（測試公司甲）：更換繼電器 https://drive.google.com/drive/folders/abc #測試公司甲 #repair #urgent [km=3]\n\n## 2026-11-03"
        ),
        "field/repairs/2026-11.md": FIXTURES["field/repairs/2026-11.md"].replace("- 維修內容：", "- 資料夾：https://drive.google.com/drive/folders/abc\n- 維修內容："),
      },
    }
  ),

  flow(
    "a possible-scam block in the brief shows pinned at the top in yellow",
    async (app) => {
      await app.goto("#/brief/2026-11-04");
      const box = app.page.locator("#pinned-alerts .scam-alert");
      await box.waitFor({ timeout: 8000 });
      eq(await box.locator("li").count(), 1, "one listed email");
      assert((await box.innerText()).includes("可能是詐騙"), "heading text kept");
      const bg = await box.evaluate((el) => getComputedStyle(el).backgroundColor);
      eq(await box.evaluate((el) => getComputedStyle(el).color), "rgb(255, 216, 77)", "bright yellow text from the stylesheet");
      eq(bg, "rgb(46, 40, 16)", "dark background so the yellow text reads");
      eq(await app.page.locator(".scam-alert").count(), 2, "in the brief and pinned on top");
      eq(await app.page.evaluate(() => document.getElementById("view").firstElementChild.id), "pinned-alerts", "pinned copy is the first thing on the page");
      eq(await app.page.evaluate(() => document.querySelector("#sec-brief h2 + .scam-alert") !== null), true, "first thing inside the brief too");
    },
    {
      files: {
        ...FIXTURES,
        "briefs/2026-11-04.md": `# 晨報 — 2026 年 11 月 4 日（星期三）

<div class="scam-alert">
<p><strong>⚠️ 可能是詐騙（1 封）：不要點信裡的連結、不要加信裡的 LINE、不要打信裡的電話</strong></p>
<ul>
<li>某商店（bulk-mail 網域） | 定期購 12 期核對 | 寄件網域不是商店官網，要你加不明 LINE | 打官網上的客服電話確認</li>
</ul>
</div>

## 行程
### 今天 11/4（星期三）
- 沒有行程
`,
      },
    }
  ),

  flow("offline: entries queue on the phone and upload when back online", async (app) => {
    await app.goto("#/log/2026-11-04");
    await app.page.waitForSelector("#entry-form");
    app.gh.online = false;
    await app.ctx.setOffline(true);
    const f = app.page.locator("#entry-form");
    await f.locator("[name=start]").fill("16:00");
    await f.locator("[name=end]").fill("17:00");
    await f.locator("[name=text]").fill("離線測試");
    await app.page.click("#save-btn");
    await app.page.waitForSelector(".entry .waiting", { timeout: 15000 });
    eq(app.gh.puts.length, 0, "nothing written while offline");
    app.gh.online = true;
    await app.ctx.setOffline(false);
    await waitPuts(app, 1);
    assert(app.gh.files[LOG].includes("- 16:00 · work · 1h · 離線測試"), "queued entry uploaded");
    await app.page.waitForTimeout(1500);
    eq(await app.page.evaluate(() => JSON.parse(localStorage.getItem("pa-app.outbox") || "[]").length), 0, "outbox empty after upload");
  }),

  flow("stale GitHub read right after a save still shows the new entry", async (app) => {
    await app.goto("#/log/2026-11-04");
    await app.page.waitForSelector("#entry-form");
    app.gh.stale = true;
    const f = app.page.locator("#entry-form");
    await f.locator("[name=start]").fill("19:00");
    await f.locator("[name=text]").fill("剛存的紀錄");
    await app.page.click("#save-btn");
    await waitPuts(app, 1);
    await app.goto("#/today");
    await app.page.waitForTimeout(1500);
    assert((await app.page.locator("#view").innerText()).includes("剛存的紀錄"), "today page lost the entry");
    await app.page.reload();
    await app.goto("#/log/2026-11-04");
    await app.page.waitForSelector(".entry:has-text('剛存的紀錄')", { timeout: 8000 });
    // A second save on top of the stale copy must keep the first one.
    await f.locator("[name=start]").fill("20:00");
    await f.locator("[name=text]").fill("第二筆");
    await app.page.click("#save-btn");
    await waitPuts(app, 2);
    assert(app.gh.files[LOG].includes("剛存的紀錄") && app.gh.files[LOG].includes("第二筆"), "second save overwrote the first");
  }),
  flow(
    "health tabs: 睡眠 weekly and monthly bar charts, 牙刷",
    async (app) => {
      await app.goto("#/health");
      await app.page.waitForSelector("#sleep-mode");
      eq(await app.page.locator(".stats-switch a").allInnerTexts(), ["😴 睡眠", "🪥 牙刷"], "運動 moved to 習慣");
      let text = await app.page.locator("#view").innerText();
      assert(text.includes("6h30m"), `week average:\n${text}`);
      assert(!text.includes("平均就寢") && !text.includes("平均起床"), "bedtime and wake tiles are gone");
      assert((await app.page.locator(".stats-switch a.on").first().innerText()).includes("睡眠"), "sleep tab is on");
      eq(await app.page.locator(".card:has-text('每晚睡眠') svg path").count(), 2, "one bar per recorded night");
      await app.page.click("[data-mode=month]");
      await app.page.waitForSelector("text=2026 年 11 月");
      eq(await app.page.locator(".card:has-text('每晚睡眠') svg .hit").count(), 30, "one slot per day of the month");
      await app.page.click("[data-step='-1']");
      await app.page.waitForSelector("text=這月沒有睡眠紀錄");

      await app.goto("#/today");
      await app.goto("#/health");
      await app.page.waitForSelector("#sleep-mode"); // the last tab is remembered
      await app.page.click("a[href='#/health/brush']");
      await app.page.waitForSelector("#brush-form");
      text = await app.page.locator("#view").innerText();
      assert(!/undefined|NaN/.test(text), text);
      eq(app.gh.puts.length, 0, "viewing health tabs must not write anything");
    },
    {
      files: {
        ...FIXTURES,
        "logs/2026-11.md": FIXTURES["logs/2026-11.md"]
          .replace("- 09:15 · work", "- 23:30 · sleep · 7h · 睡眠・佳 [sleep_q=1]\n- 09:15 · work")
          .replace("- 08:00 · work", "- 00:30 · sleep · 6h · 睡眠\n- 08:00 · work")
          .concat("- 19:00 · exercise · 1h · 重訓 #gym\n"),
      },
    }
  ),
];
