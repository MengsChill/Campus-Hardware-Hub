# Cheat Sheet – Campus Hardware Lending System

Quick reference: where everything lives and what each file does.

```bash
npm install      # install dependencies
npm run dev      # start with auto-reload → http://localhost:3000
npm start        # start (production)
npm test         # run the API tests on a temporary database
```

## Folder structure

```
MINI_PROJECT/
├── server.js            ← START HERE: the Express app (entry point)
├── server/              ← BACK END (Node.js + PostgreSQL/Supabase)
│   ├── config.js
│   ├── db.js
│   ├── helpers.js
│   ├── mailer.js
│   └── routes/          ← one file per module of the API (/api/...)
├── public/              ← FRONT END (everything the browser downloads)
│   ├── *.html           ← one file per page
│   ├── favicon.svg
│   ├── css/
│   └── js/
│       ├── *.js         ← shared scripts used by many pages
│       └── pages/       ← one script per page
├── tests/               ← automated tests (npm test)
├── data/                ← local database for development (auto-created, not in git)
├── uploads/             ← uploaded photos (auto-created, not in git)
├── package.json         ← dependencies + npm scripts
├── render.yaml          ← deployment settings for Render
├── README.md            ← project overview, demo accounts, modules
├── ADDING-HARDWARE.md   ← how to add hardware (website or SQL)
└── CHEATSHEET.md        ← this file
```

**How a page works:** browser opens `public/xxx.html` → loads `css/*.css` →
loads `js/auth.js` → `js/app.js` → `js/pages/xxx.js` → that script calls
`/api/...` → handled by `server/routes/*.js` → reads/writes the Supabase database (or the local one in `data/`).

---

## Root files

| File | Function |
|------|----------|
| `server.js` | Creates the Express app: security headers, mounts every `/api/*` route, serves pages from `public/` (with login/role guards), serves uploads to signed-in users, runs background jobs every 5 min |
| `package.json` | Project name, dependencies (express, bcryptjs, cookie-parser, nodemailer) and the `dev` / `start` / `test` scripts |
| `package-lock.json` | Exact installed dependency versions (auto-generated – don't edit) |
| `render.yaml` | Render deployment config (free plan, demo mode, environment variables) |
| `.gitignore` | Keeps `node_modules/`, `data/`, `uploads/`, `.env` out of git |
| `.env.example` | Template for `.env`: Supabase connection details for running on your laptop |
| `README.md` | Full project description, demo accounts, the six modules, booking flow |

## Back end – `server/`

| File | Function |
|------|----------|
| `server/config.js` | **All business rules in one place**: Trust Points, limits, time windows, admin secret code, demo mode. Change numbers here, not in the code |
| `server/db.js` | Connects to Supabase (PostgreSQL), creates every table if missing, and provides `db.get / all / run / insert / transaction`. Demo accounts only with `SEED_DEMO_DATA=true` |
| `server/storage.js` | Saves, serves and deletes photos in Supabase Storage (or the local `uploads/` folder) |
| `server/helpers.js` | Shared tools: sessions & login guards, notifications, Trust Points changes, escrow money ledger, image upload/verify, date helpers, error responses |
| `server/mailer.js` | Sends password-reset emails via SMTP (does nothing if `SMTP_HOST` isn't set) |

### API routes – `server/routes/`

| File | URL prefix | Module | Function |
|------|-----------|--------|----------|
| `auth.js` | `/api/auth` | 1 | Register, login (with lockout), logout, current user, forgot / reset password |
| `account.js` | `/api/me`, `/api/users` | 1 | View/edit profile, avatar, change password, deactivate account, notifications, sidebar badge counts, dashboard data, public profiles |
| `tools.js` | `/api/tools` | 2 | Listings: categories/meta, search & filter, view one, add, edit, change status (available / maintenance), remove |
| `loans.js` | `/api/loans` | 3 & 4 | Bookings: create, pay, accept, counter-offer, decline, cancel, PIN handover, return, inspect, admin void, in-booking chat + chat inbox, background jobs (expiry, reminders) |
| `disputes.js` | `/api/disputes` | 5 | File a damage claim, add statements/evidence, admin resolve / dismiss / settle |
| `reviews.js` | `/api/reviews` | 6 | List reviews, write/edit a review, admin hide or delete reviews |
| `admin.js` | `/api/admin` | Admin | Manage users (flag review, suspend, change role) and reports/statistics |

## Front end – `public/`

### Pages (`public/*.html`)

| Page | Who | Script | Function |
|------|-----|--------|----------|
| `login.html` | Public | `js/auth.js` | Sign in, forgot password, demo sign-in buttons |
| `register.html` | Public | `js/register.js` | Create a student or admin account |
| `dashboard.html` | All | `js/dashboard.js` | Home after login: stats and recent activity |
| `catalog.html` | All | `js/pages/catalog.js` | Browse, search and filter hardware listings |
| `disputes.html` | All | `js/pages/disputes.js` | Students see their cases; admins decide them |
| `notifications.html` | All | `js/pages/notifications.js` | All notifications, mark as read |
| `profile.html` | All | `js/pages/profile.js` | Edit details, Trust Points, change password, deactivate |
| `my-tools.html` | Student | `js/pages/my-tools.js` | My Listings: add / edit / maintenance / remove my hardware |
| `requests.html` | Student | `js/pages/requests.js` | Lending Requests: bookings for items I lend (lender side) |
| `my-loans.html` | Student | `js/pages/my-loans.js` | My Bookings: items I'm renting (borrower side) |
| `checkout.html` | Student | `js/pages/checkout.js` | Simulated payment gateway (test cards only) |
| `history.html` | Student | `js/pages/history.js` | Finished bookings and writing reviews |
| `chat.html` | Student | `js/pages/chat.js` | Chat inbox: every booking conversation in one place, online status, rate the other person after a completed booking |
| `manage-tools.html` | Admin | `js/pages/manage-tools.js` | Moderate / remove any listing |
| `manage-users.html` | Admin | `js/pages/manage-users.js` | Review flagged users, suspend, roles, Trust Points |
| `bookings.html` | Admin | `js/pages/bookings.js` | Oversee all bookings, void meetups that never happened |
| `reports.html` | Admin | `js/pages/reports.js` | System reports and statistics |

### Shared scripts (`public/js/`)

| File | Function |
|------|----------|
| `auth.js` | Login page logic + shared auth helpers (email domain checks, API calls for sign-in) |
| `app.js` | **App shell for every signed-in page**: sidebar, top bar, `App.api()` fetch helper, modals, toasts, photo uploads, chat, receipts, profile popups. Pages start with `App.ready(user => …)` |
| `register.js` | Register page: student/admin tabs, field validation, secret code |
| `password-rules.js` | Password strength rules – used by **both** the browser and the server so they always match |
| `dashboard.js` | Dashboard page: loads live stats and the activity feed |
| `tools-ui.js` | Listing cards + listing-detail popup (photos, specs, reviews, booking form → checkout) |
| `loans-ui.js` | Booking cards + every booking action button (pay, accept, counter, cancel, PIN, return, inspect, dispute, review, chat, receipt) |
| `chat.js` | The booking chat window (messages, polling, sending), opened from booking cards and the Chat page |
| `pages/*.js` | One script per page – see the Pages table above |

### Styles (`public/css/`)

| File | Function |
|------|----------|
| `style.css` | Base theme (colours, fonts, buttons, forms) + login/register page styles |
| `dashboard.css` | Signed-in layout: sidebar, top bar, dashboard cards |
| `app.css` | Components for app pages: page headers, tables, badges, cards, modals |

## Tests – `tests/`

| File | Function |
|------|----------|
| `api.test.js` | Tests the escrow money flow, auth, paging and demo mode against a temporary database |
| `production.test.js` | Starts a real server in production/demo mode and checks the deployed settings |

## Auto-created folders (not in git)

| Folder | Function |
|--------|----------|
| `data/` | Local development database (`data/pglite`). Delete it to start again from empty |
| `uploads/` | Photos uploaded by users (avatars, listings, evidence) |
| `node_modules/` | Installed packages (`npm install`) |

---

## "Where do I change…?"

| I want to… | Edit |
|------------|------|
| Change a rule (Trust Points, deposit limit, time windows) | `server/config.js` |
| Add a database column/table or demo data | `server/db.js` |
| Add hardware to the catalog | Website (**My Listings**) or SQL – see `ADDING-HARDWARE.md` |
| Add/change an API endpoint | `server/routes/<module>.js` |
| Change what a page shows | `public/<page>.html` + `public/js/pages/<page>.js` |
| Change the sidebar/top bar or popups | `public/js/app.js` |
| Change booking buttons/cards | `public/js/loans-ui.js` |
| Change listing cards/booking form | `public/js/tools-ui.js` |
| Change colours/fonts | `public/css/style.css` |
| Add a new page | new `public/x.html` + `public/js/pages/x.js`, then add `'x'` to the page list in `server.js` |
