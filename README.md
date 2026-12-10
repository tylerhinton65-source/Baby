# Sprout

(Formerly "Baby Tracker.")

A home-screen baby log for our family: nursing timer (left/right), bottles (breast milk / formula), solid foods and pouches counted in calories *and* milk-ounce equivalents, every kind of diaper, sleep with nap predictions and nap-transition readiness, and baths. Multiple kids supported.

- Plain HTML/CSS/JS, no build step. Served by GitHub Pages.
- Works offline (IndexedDB + service worker).
- Syncs between phones through a private GitHub repo (or optionally Supabase) — see **SETUP.md**.

## Adding a new kind of log later
Everything is stored as flexible JSON records, so no database changes are needed:
1. Add the type to `TYPES` in `app.js` (icon, label, color).
2. Add a sheet function in `SHEETS` and a case in `saveSheet()`.
3. Optionally add it to `QUICK` (home buttons), `describe()` and `dayTotals()`.
4. Bump the version in three places: `APP_VERSION` in `app.js`, `version.json`, and `VERSION` in `sw.js` (plus the `?v=` on the CSS/JS links in `index.html`).
