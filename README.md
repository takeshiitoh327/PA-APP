# pa-app

A small PWA front end for a private `personal-assistant` repo: today's morning brief and evening review, daily log input, and log statistics.

**This repo holds code only.** All data stays in the private repo and is read and written in the browser through the GitHub Contents API with a fine-grained token that only has Contents read/write on that one repo. The token is stored in the browser's `localStorage` and only sent to `api.github.com`.

## Pages

- `#/today[/YYYY-MM-DD]`: the day's log entries, open commitments, brief and review. `#/brief/DATE` and `#/review/DATE` jump to that section (used by the Telegram alerts).
- `#/log[/YYYY-MM-DD]`: add, edit or delete log entries, close plans, set the day's mood.
- `#/habits/exercise|meditation|reading`: 🎯 習慣. 運動: the week's plan (saved to `notes/exercise-plan.md`, see `js/plan.js`) next to what was logged, and week/month/quarter statistics (month adds the calendar, quarter a per-week table). 冥想 and 閱讀: a 今天做了什麼 box that writes a `meditation` or `reading` entry, and week/month/quarter statistics with the list of what was done.
- `#/weekly[/YYYY-MM-DD]`: the Sunday weekly review from `weekly/`, newest first, with links to older weeks.
- Today page: a 運動・冥想 card for the week (Sunday to Saturday) against the targets in `notes/habits.md`; hidden when that file is missing. `js/habits.js` mirrors `log_stats.py --habits`.
- Log page → 快速記錄 → 🧘 冥想: save a meditation entry (`- 21:00 · meditation · 10m · 冥想`) directly or with a countdown timer; 🏃 運動 also has 跑步機 and 健身車 (saved as `#run` and `#bike`).
- 健康 keeps 睡眠 and 牙刷; the exercise calendar moved to 習慣 → 運動 (month).
- `#/stats`: hours by category, per-day chart, tags, metrics, mood, commitments, heatmap for a week, month, year, all time or a custom range.
- `#/settings`: token and repo.

## Data format

Reads and writes `logs/YYYY-MM.md` in the format the `/log` skill uses (`- HH:MM · category · duration · text #tag [metric=value]`). `js/stats.js` mirrors `scripts/log_stats.py` so both report the same numbers.

## Tests

`node tests/run.mjs` runs property checks on the file formats and end-to-end checks that drive the app in Chromium (Playwright) against a fake GitHub API. Run it before every push; see `.claude/skills/verify/SKILL.md`.

## Deploy

GitHub Pages, branch `main`, folder `/`. No build step. Bump `VERSION` in `sw.js` and `APP_VERSION` in `js/app.js` when changing files so phones pick up the update.

Vendored: [marked](https://github.com/markedjs/marked) 12.0.2 (MIT) and [DOMPurify](https://github.com/cure53/DOMPurify) 3.1.6 (Apache-2.0 / MPL-2.0); licenses in `vendor/`.
