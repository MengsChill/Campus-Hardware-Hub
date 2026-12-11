# Campus Hardware Lending System

A peer-to-peer web app where students rent out the hardware and tools they own to other
students. Payments are held in escrow, the handover is verified face to face with a 4-digit
PIN, admins settle disputes from the held deposit, and every student has Trust Points that
rise and fall with their behaviour.

## Technologies

| Part | Technology |
|------|------------|
| Server | Node.js 22 + Express 4 |
| Database | PostgreSQL: Supabase online, or PGlite (PostgreSQL running inside Node) on your own computer |
| Front end | Plain HTML, CSS and JavaScript (no framework, no build step) |
| Security | bcrypt password hashing, HttpOnly session cookies |
| Tests | Node's built-in test runner (`node --test`) |

## How to run it

**Requirement:** [Node.js](https://nodejs.org) **22.13 or newer** (check with `node -v`).

```bash
npm install        # install the dependencies (once)
npm run dev        # start the website
```

Then open **http://localhost:3000** in a browser.

No database setup and no `.env` file are needed: `npm run dev` creates a local database in
`data/pglite` and stores photos in `uploads/` automatically. Delete those two folders to
start again from empty.

### First use

The site starts with no accounts and no listings.

1. **Create an admin:** open **Register**, choose **Admin**, use a staff email
   (e.g. `name@tarc.edu.my`), a staff ID such as `T98765432`, and the admin secret code. The local default code is
   **`CHH-ADMIN-2026`** (change it with `ADMIN_SECRET_CODE`).
2. **Create students:** register with a `@student.tarc.edu.my` email.
3. **Add money:** students pay with *Campus Credit*, a simulated wallet. Top up
   RM 10/20/50/100 on the **Wallet** page (no real money is involved).
4. **List an item:** **My Listings → Add a listing**, then book it from another student account.

### All commands

| Command | What it does |
|---------|--------------|
| `npm install` | Installs the dependencies |
| `npm run dev` | Starts the site with the local database and restarts it when a file changes |
| `npm start` | Starts the site without auto-restart (used by the live server on Render) |
| `npm run dev:supabase` | Starts the site using the Supabase database from your `.env` file |
| `npm test` | Runs the automated tests on a temporary database (your data is not touched) |

### Settings (optional environment variables)

Copy `.env.example` to `.env` to use them. Never commit `.env`: it holds passwords.

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | Supabase **Session pooler** connection string. Not set = local database |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Store photos in a private Supabase Storage bucket. Not set = local `uploads/` folder |
| `ADMIN_SECRET_CODE` | Secret code required to register an admin account |
| `PORT` | Port number (default 3000) |
| `DATA_DIR`, `UPLOAD_DIR` | Where the local database and photos are stored |

## The six modules

| # | Module | Where | Create / Read / Update / Delete + unique feature |
|---|--------|-------|-----------------------------------------------|
| 1 | User Authentication & Profile | `register.html`, `profile.html`, admin **Manage Users** | Register students (university email enforced) or admins (server-checked secret code, 5 tries then 15-min lock) · view profile, role, active bookings, Trust Points & history · update profile, phone, password · deactivate own account when nothing is in progress · **forgot password: enter campus email + Student/Staff ID + phone; if all three match, set a new password (5 wrong tries lock it for 15 min).** Forgotten details: use **Contact the admin** on the sign-in page · **accounts below 50 Trust Points are auto-flagged and cannot start new bookings until an admin clears the flag (or suspends the account)** |
| 2 | Hardware Inventory & Listing | **My Listings**, **Browse Hardware** | Add listings with up to 5 photos, category, specs, condition, daily rate, deposit · search/filter by category, price, availability, condition · edit details/photos/price, mark *Available* or *Under Maintenance* (*On Loan* is automatic) · remove with a reason · **per-item rate and deposit** |
| 3 | Booking & Online Payment | tool details → **Checkout**, **My Bookings**, **Lending Requests** | Choose dates, propose handover time & place, see the total, pay rental + deposit with Campus Credit (simulated wallet) · view status, receipt, handover details · lender accepts or counter-proposes · either side cancels before handover (full refund, kept in history) · **escrow, structured counter-offers with automatic refund on decline, in-booking chat** |
| 4 | Handover Verification & Status Tracking | booking cards | 4-digit PIN issued to the borrower when the booking is confirmed · stage tracker (Payment completed → Handed over → Returned, pending inspection → Completed) · lender enters the PIN at pickup; after the return the lender inspects and the deposit is refunded · admin/system voids meetups that never happened · **PIN releases the rental fee; deposit held until the return or dispute is settled** |
| 5 | Dispute & Damage Management | **Disputes** | Lender files a damage / lost / not-returned claim with photos · both sides add statements and evidence; full decision history · admin decides the deposit deduction; confirmed violations deduct Trust Points automatically · dismiss invalid claims or close settled ones · **deposit-based settlement + automatic penalties** |
| 6 | Rating, Review & Feedback | **History & Reviews**, profiles, tool details | 1–5★ + comment for the other person (and the item, for borrowers) once per booking · averages and comments on listings and profiles · edit within 7 days (bonus recalculated); admins hide abusive comments (rating kept) · admins remove fake reviews (excluded from average, bonus reversed) · **5★ +3, 4★ +1 Trust Points; ≤2★ triggers a reputation warning** |

## How a booking flows

```
Borrower books & pays ──► escrow holds rental + deposit
Lender accepts the handover (or counter-offers; decline = full refund)
        ──► booking confirmed, borrower receives a 4-digit PIN
Meet face to face: lender types the borrower's PIN
        ──► loan starts, rental fee released to the lender
Borrower returns the item + condition photo
Lender inspects ──► all good: deposit refunded, +2 Trust Points if on time
               └──► problem: dispute → admin decides deduction and penalty
```

Background jobs (every 5 minutes): unpaid bookings expire after 30 minutes; confirmed bookings
with no handover 2 days after the start date are voided and refunded; returns not inspected
within 3 days are completed with the deposit refunded; due-date and overdue reminders.

All rule numbers (Trust Points, limits, time windows) live in **`server/config.js`**.

## Security

- Passwords hashed with bcrypt; strength rules shared by browser and server (`public/js/password-rules.js`).
- HttpOnly, SameSite session cookies; 5 failed logins lock an account for 15 minutes.
- Every page and API route checks the session and role on the server; JSON-only API (CSRF defence).
- Handover PIN compared in constant time, 5 wrong tries lock PIN entry for 15 minutes.
- Images resized in the browser, verified by file signature on the server, served only to signed-in users.
- Payments use a **simulated Campus Credit wallet**: no real money and no card details are involved.

## Folder structure

```
server.js                 Starts Express: security headers, API routes, pages, background jobs
server/                   Back end
  config.js               All business rules in one place (Trust Points, limits, time windows)
  db.js                   Database connection, table definitions, query helpers
  helpers.js              Shared tools: sessions, login guards, notifications, Trust Points, escrow
  wallet.js               Campus Credit balance (the only code that changes it)
  storage.js              Photo storage (Supabase Storage or the local uploads/ folder)
  routes/                 One file per part of the API
    auth.js               Register, login, logout, forgot password       (/api/auth)
    account.js            My profile, notifications, public profiles       (/api/me, /api/users)
    tools.js              Listings: add, search, edit, remove               (/api/tools)
    loans.js              Bookings, payment, handover PIN, chat, jobs       (/api/loans)
    disputes.js           Claims and admin decisions                        (/api/disputes)
    reviews.js            Ratings, reviews and moderation                   (/api/reviews)
    wallet.js             Wallet balance and top-ups                        (/api/wallet)
    support.js            Contact Admin tickets                             (/api/support)
    admin.js              Admin user management and reports                 (/api/admin)
public/                   Front end (sent to the browser)
  *.html                  One file per page
  favicon.svg             Browser tab icon
  css/                    style.css (sign-in pages + colours) · dashboard.css (layout) · app.css (components)
  js/                     Scripts shared by several pages
    auth.js               Talks to the API; sign-in page and form helpers (loaded on every page)
    app.js                Menu, top bar and shared UI: dialogs, photo upload, receipts, profiles
    tools-ui.js           Listing cards and the booking form
    loans-ui.js           Booking cards and every booking action (pay, accept, PIN, return…)
    chat.js               Booking chat window
    field-rules.js        Form rules (email, ID, phone) shared by the browser and the server
    password-rules.js     Password rules shared by the browser and the server
    pages/                One script per page, named after its HTML file
tests/                    Automated tests
  api.test.js             The whole booking, payment, refund and dispute flow through the API
  field-rules.test.js     Form and password rules
  production.test.js      Security headers and caching in production mode
render.yaml               Deployment settings for Render (the live website)
.env.example              Template for the optional settings
```

Folders created automatically and not part of the source: `node_modules/` (by `npm install`),
`data/` and `uploads/` (local database and photos). All three are ignored by Git.

## Deploying on Render

`render.yaml` uses Render's **free plan**. Render's disk is wiped on every restart, so the
database and photos live in Supabase. `DATABASE_URL`, `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` are kept in the Render environment group **Campus Hardware Hub**,
and Render generates its own `ADMIN_SECRET_CODE` (see the service's **Environment** tab).
Tables and the photo bucket are created automatically on first start. The service runs in
Singapore, the same region as the Supabase project, so database queries stay fast.
