# Application Tracker

A lightweight, privacy-first job application tracker that runs in your browser and stores your records inside your own Google Drive. Log submitted applications with saved job descriptions, inspect submission trends, archive older records, and export JSON backups anytime.

Built with React, Vite, and `sql.js` (WebAssembly SQLite), and deployed to GitHub Pages via GitHub Actions.

## Features

- **Google Sign-In & Drive Storage**: Signs in with Google using the non-sensitive `drive.file` scope and stores data in two SQLite files in your Drive (`application-tracker-current.sqlite` and `application-tracker-archive.sqlite`), backed by a silent IndexedDB write-through cache for instant updates and session-expiry resilience.
- **Applied**: Log applications (company, role, job link, location, applied date, status, and saved job description), search and filter, edit inline, and browse 10 applications per page.
- **Analytics**: Filter summary metrics and the submission cadence chart by **1 Week**, **1 Month**, or **6 Months**, and paginate through submitted applications and company totals (10 per page).
- **Archive**: Lazily loads `application-tracker-archive.sqlite` when opened, with 10-row pagination, search/filters, and one-click restore to Active.
- **Settings**: View Google Account storage quota alongside SQLite file sizes, archive or permanently clean up records older than a chosen date, export/import JSON backups (including `job-radar` application exports), and switch between Light, Dark, or System themes.
- **Opt-in GA4 Analytics**: Loads only after explicit consent in the banner (changeable anytime in **Settings > Privacy**). Records page views and `save_application` events (company name only) without user IDs, emails, job links, or job descriptions.

## Run locally

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # production build into dist/
npm run preview   # serve dist/ locally
```

Needs Node 22 (or 18+). Copy `.env.example` to `.env` (git-ignored) to set `VITE_GOOGLE_CLIENT_ID`, optional `VITE_GA_MEASUREMENT_ID`, and Docker host ports.

### With Docker

```bash
docker compose up --build                  # dev server: http://localhost:5274
docker compose --profile prod up --build   # nginx prod build: http://localhost:8181
```

## Deploy (GitHub Pages)

1. In GitHub repo **Settings > Pages > Build and deployment**, set **Source** to **GitHub Actions**.
2. Add repository secrets under **Settings > Secrets and variables > Actions**:
   - `GOOGLE_CLIENT_ID` (required: public Google OAuth 2.0 Web Client ID)
   - `GA_MEASUREMENT_ID` (optional: e.g. `G-XXXXXXXXXX`)
3. Commit `package-lock.json` after running `npm install`.
4. Push to `main` (or trigger manually from the **Actions** tab).

## Google Cloud OAuth setup

The OAuth client ID is public by design (never commit a client secret). In Google Cloud Console:

1. Enable the **Google Drive API**.
2. Configure **Google Auth Platform > Branding** with your homepage (`https://aseemmehta.github.io/job-application-tracker/`), `privacy.html`, and `terms.html` URLs.
3. Add only the `https://www.googleapis.com/auth/drive.file` scope under **Data Access**.
4. Add your **Authorized JavaScript origins** on the Web OAuth client:
   - `http://localhost:5173`
   - `http://localhost:5274`
   - `http://localhost:8181`
   - `https://aseemmehta.github.io`

## Project layout

```
index.html                       Vite entry
src/main.jsx                     React entry
src/config.js                    Public build-time env values
src/App.jsx                      Google Login gate, hash router, Drive sync wiring
src/styles.css                   White-and-emerald editorial theme + dark mode
src/lib/db.js                    sql.js WASM SQLite schema, pagination, and analytics queries
src/lib/data.js                  Validation, period helpers, cadence buckets, byte formatting
src/lib/storage.js               Google OAuth, silent IndexedDB cache, Drive SQLite sync
src/lib/analytics.js             Opt-in GA4 (page_view + save_application events)
src/components/Login.jsx         Google Sign-In entry screen
src/components/Applied.jsx       Applied tab (add, search/filter, inline edit, 10-row paging)
src/components/Analytics.jsx     Analytics tab (1W/1M/6M filter, KPIs, chart, paged tables)
src/components/Archive.jsx       Archive tab (lazy-loaded SQLite archive, restore, paging)
src/components/Settings.jsx      Storage quota, date archive/cleanup, backup, privacy, theme
src/components/Consent.jsx       GA4 consent banner and privacy panel
src/components/ConfirmDialog.jsx Confirmation modal
public/privacy.html              Public privacy policy for OAuth consent screen
public/terms.html                Public terms of service
.github/workflows/deploy.yml     GitHub Pages build & deploy workflow
.github/dependabot.yml           Weekly npm & GitHub Actions updates
```
