# Adding Hardware – Step-by-Step Guide

The system starts with **no hardware listed**. Only the demo accounts are created.
This guide shows how to add items yourself, in two ways:

| Method | Best for | Photos? | Checks the rules? |
|--------|----------|---------|-------------------|
| **A. Through the website** (recommended) | Normal use, demos, your presentation | Yes, up to 5 | Yes, the server validates every field |
| **B. Straight into the database (SQL)** | Quickly filling the catalog with test data | No | No, you must follow the rules yourself |

> **Start from an empty catalog.** Demo data is only created when the database is new.
> If you ran the project before this change, your `data/campus.db` still has the old items.
> Stop the server, delete the `data/` and `uploads/` folders, then run `npm run dev` again.

---

## Method A – Add hardware through the website

1. Start the server:
   ```bash
   npm run dev
   ```
2. Open <http://localhost:3000/login.html> and sign in as a **student**. Admins can't list
   hardware; they only moderate it. You can use a demo account:

   | Email | Password |
   |-------|----------|
   | `sara@student.tarc.edu.my`  | `Lend#Gadget26`  |
   | `ahmad@student.tarc.edu.my` | `Borrow#Tools26` |

3. In the sidebar, click **My Listings**, then **Add a listing**.
4. Fill in the form:

   | Field | What to enter | Rule |
   |-------|---------------|------|
   | Name | e.g. `Arduino Uno Starter Kit` | At least 3 characters, max 80 |
   | Category | Pick one from the list | Required |
   | Condition | Like new / Good / Fair / Worn | Required |
   | Description | What's included, how to use it | At least 10 characters |
   | Specs | One spec per line (optional) | Max 1000 characters |
   | Pick-up location | e.g. `Block D, Library foyer` | At least 3 characters |
   | Max rental days | e.g. `7` | 1 – 14 days |
   | Daily rate (RM) | e.g. `4.00` | RM 0 – 200 |
   | Security deposit (RM) | e.g. `50.00` | RM 0 – 2000 |
   | Photos | JPG, PNG or WebP | Up to 5; the first one is the cover |

5. Click **Save**. The item now appears in **Browse Hardware** for other students.
6. To test a booking, sign out and sign in as a **different** student (you can't book your
   own item). Open the item in Browse Hardware and book it.

**What happens behind the scenes:** the form sends `POST /api/tools`.
`server/routes/tools.js` checks every field in `readToolInput()`, saves the photos, then
inserts one row into the `tools` table and one row per photo into `tool_photos`.

---

## Method B – Insert hardware directly with SQL

macOS already includes the `sqlite3` command. On Windows, download the "command-line tools"
from <https://sqlite.org/download.html>.

### Step 1 – Open the database

Stop the server first (`Ctrl + C`), then from the project folder:

```bash
sqlite3 data/campus.db
```

Then turn on the safety check that stops you adding an item for a user who doesn't exist
(the `sqlite3` tool leaves it off by default):

```sql
PRAGMA foreign_keys = ON;
```

### Step 2 – Find the owner's user id

Every item must belong to a **student**:

```sql
SELECT id, full_name, email FROM users WHERE role = 'student';
```

Example result: `3 | Sara Wong | sara@student.tarc.edu.my` means Sara's id is **3**.

### Step 3 – Insert an item

```sql
INSERT INTO tools (owner_id, name, category, description, specs, condition, location, max_days, daily_rate, deposit)
VALUES (
  3,                                   -- owner_id   (Sara, from step 2)
  'Arduino Uno Starter Kit',           -- name
  'computing',                         -- category   (see the table below)
  'Arduino Uno R3 with breadboard, jumper wires, LEDs and sensors.',
  'ATmega328P, 14 digital I/O' || char(10) || 'USB cable included',  -- specs: char(10) = new line
  'good',                              -- condition  (see the table below)
  'Block D, Library foyer',            -- pick-up location
  14,                                  -- max_days   (1–14)
  400,                                 -- daily_rate in SEN: RM 4.00 = 400
  5000                                 -- deposit    in SEN: RM 50.00 = 5000
);
```

> ⚠️ **Money is stored in sen (RM × 100)**, so `RM 4.00` is `400`. If you type `4`, the item
> will cost RM 0.04 per day.

### Step 4 – Add several items at once (optional)

```sql
INSERT INTO tools (owner_id, name, category, description, condition, location, max_days, daily_rate, deposit) VALUES
  (3, 'Digital Multimeter UT33D', 'electrical', 'Auto-ranging multimeter with test leads.',        'good', 'Block D, Library foyer',     7,  300,  3000),
  (3, 'Digital Vernier Caliper',  'measuring',  '150 mm stainless steel caliper, battery included.', 'new',  'Block D, Library foyer',     5,  200,  4000),
  (2, 'Cordless Drill 12V',       'mechanical', 'Two batteries, charger and a drill bit set.',      'fair', 'Block A, Engineering Lab 2', 3,  800, 15000),
  (2, 'Raspberry Pi 4 (4GB)',     'computing',  'Case, 32GB microSD card and USB-C power supply.',  'good', 'Block A, Engineering Lab 2', 14, 600, 12000);
```

### Step 5 – Check it worked, then quit

```sql
SELECT id, name, owner_id, daily_rate / 100.0 AS rm_per_day, status FROM tools;
.quit
```

Start the server again (`npm run dev`) and open **Browse Hardware**. The items are there.
Photos can be added later: sign in as the owner, open **My Listings**, then **Edit**.

### Allowed values

| Column | Allowed values |
|--------|----------------|
| `category` | `electrical` (Electrical & Electronics), `mechanical` (Mechanical & Hand Tools), `measuring` (Measuring Instruments), `computing` (Computing & Boards), `others` |
| `condition` | `new` (Like new), `good`, `fair`, `worn` |
| `status` | `available` (default, can be booked), `maintenance` (shown but can't be booked) |
| `max_days` | 1 – 14 (`MAX_LOAN_DAYS` in `server/config.js`) |
| `daily_rate` | 0 – 20000 sen (RM 0 – 200) |
| `deposit` | 0 – 200000 sen (RM 0 – 2000) |

The lists come from `CATEGORIES` and `CONDITIONS` in `server/helpers.js`, and the limits come
from `server/config.js`. Method A checks them for you; Method B does not.

### Useful extra commands

```sql
-- Put an item under maintenance (it can't be booked)
UPDATE tools SET status = 'maintenance' WHERE id = 1;

-- Change a price to RM 5.50 per day
UPDATE tools SET daily_rate = 550 WHERE id = 1;

-- Delete an item that has no bookings
DELETE FROM tools WHERE id = 1;
```

> Only `DELETE` an item that has never been booked. Deleting a row also deletes its bookings
> and reviews. On the website, **Remove** keeps the history and just hides the item.

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| "Add a listing" button is missing | You're signed in as an admin. Sign in as a student |
| Item doesn't show in Browse Hardware | Check `status` is `available`, and that you're not filtering by category or price |
| Price shows as RM 0.04 | You entered RM instead of sen in SQL. Multiply by 100 |
| `FOREIGN KEY constraint failed` | The `owner_id` doesn't exist. Run the query in step 2 again (this check only works after `PRAGMA foreign_keys = ON;`) |
| `database is locked` | The server is still running. Stop it with `Ctrl + C` |
| Want to start over | Stop the server, delete `data/` and `uploads/`, run `npm run dev` |
