# Business Automation — Setup Guide

How to set up, run and maintain the Business Automation databases.
Design background: `docs/BUSINESS_AUTOMATION_PLAN.md`.

---

## 1. What gets created

| Thing | Name | Who creates it |
|---|---|---|
| Control database (tenants, businesses, setup runs) | `wa_akg_business` | App on startup, or `npm run business:migrate` |
| One database per tenant | `biz_<slug>` | Dashboard wizard, or `create-tenant` |
| One MySQL user per tenant (read/write rows only, own database only) | `t_<slug>` | `create-tenant` |

The main app database (`wa_akg`) is unchanged, apart from one new column: `Session.mode` (`PERSONAL` or `BUSINESS`).

---

## 2. Settings (`.env`)

All of these are optional. With everything empty, it works out of the box using your `DATABASE_URL` login.

| Variable | Default | What it does |
|---|---|---|
| `BUSINESS_AUTOMATION_ENABLED` | `true` | `false` stops the app from creating or upgrading the business databases on startup |
| `ENCRYPTION_KEY` | uses `AUTH_SECRET` | Key used to encrypt tenant database passwords **and the WhatsApp login data**. See §3 before touching it |
| `BUSINESS_DB_ADMIN_URL` | `DATABASE_URL` login | MySQL login used to create databases and users. Needs root-level rights. See §3 |
| `BUSINESS_DATABASE_URL` | `DATABASE_URL` login + `/wa_akg_business` | Where the control database lives |
| `BUSINESS_TENANT_DB_HOST` | host of the admin URL | `host:port` the app uses to reach tenant databases |
| `BUSINESS_TENANT_USER_HOST` | `%` | Host part of tenant MySQL users (`'t_x'@'%'`) |
| `BUSINESS_TENANT_CONNECTION_LIMIT` | `5` | Connections per tenant |
| `BUSINESS_TENANT_CLIENT_CACHE` | `50` | Max tenant connections kept open at once |
| `PORTAL_INTERNAL_SECRET` | empty (off) | Shared secret for the business portal's private send endpoint (≥ 32 chars). See §7c |
| `BUSINESS_MEDIA_DIR` | `data/business` | Where customers' payment screenshots are saved (`<dir>/<tenant>/proofs/`). Not served publicly. In Docker it's inside the `app_data` volume |

---

## 3. Before you deploy (do once)

### 3.1 Lock the encryption key

The tenant database passwords are stored encrypted. The WhatsApp login data in `wa_akg` is encrypted with the same key. The key is `ENCRYPTION_KEY`, or `AUTH_SECRET` if `ENCRYPTION_KEY` is empty.

If the key ever changes:
- every linked WhatsApp number is logged out and has to scan the QR again;
- the app can no longer open any tenant database (fix: `retry-tenant <slug>` for each one, which sets a new password).

**Recommended:** copy the current `AUTH_SECRET` value into `ENCRYPTION_KEY`:

```env
AUTH_SECRET="abc...xyz"
ENCRYPTION_KEY="abc...xyz"      # same value, copied once
```

Nothing changes today, because the key is the same. Later you can change `AUTH_SECRET`, which logs everyone out of the dashboard, without breaking WhatsApp sessions or tenants.

**Never** put a brand-new random value into `ENCRYPTION_KEY` on a server that already has linked WhatsApp sessions.

Keep a copy of this value in your password manager together with your database backups. A backup can't be used without it.

### 3.2 Decide which MySQL login creates the tenant databases

Creating a tenant runs `CREATE DATABASE`, `CREATE USER` and `GRANT`, so this login needs root-level rights.

- **Docker (default, recommended for now):** leave `BUSINESS_DB_ADMIN_URL` empty. It uses `root` from `DATABASE_URL`. This is the setup that was tested.
- **Separate admin login:** set `BUSINESS_DB_ADMIN_URL="mysql://biz_admin:PASSWORD@db:3306/mysql"`. That login needs `ALL PRIVILEGES ... WITH GRANT OPTION` and `CREATE USER`. It also has to be able to open the `mysql` system database, because that is where the code connects first. This hasn't been tested yet.

Root is only used to create, upgrade or delete databases. At runtime each tenant is read and written through its own `t_<slug>` user.

---

## 4. First-time setup

### 4.1 Docker (production)

```bash
# 1. edit .env (see §3), then build and start
docker compose up -d --build

# 2. check the logs: the control database is created automatically
docker compose logs app | grep -i business
#    expect: "Control plane migrated: 0001_init.sql"   (first start only)

# 3. create a tenant (inside the container)
docker compose exec app npx tsx scripts/business-db.ts create-tenant arena_one "Arena One Sports"
docker compose exec app npx tsx scripts/business-db.ts list
```

The image already runs `npm run db:generate` while building, and `prisma db push` on start, which adds `Session.mode`.

### 4.2 Local development

```bash
npm install
npm run db:push              # updates wa_akg (adds Session.mode) and generates all 3 Prisma clients
npm run business:migrate     # creates wa_akg_business + upgrades tenants
npx tsx scripts/business-db.ts create-tenant arena_one "Arena One Sports"
npm run dev
```

If you only pulled new code (no database change), run `npm run db:generate`. The generated clients live in `src/generated/`, which is not committed.

---

## 5. Command reference

Run locally with `npx tsx scripts/business-db.ts <command>`, or in Docker with `docker compose exec app npx tsx scripts/business-db.ts <command>`. The script reads `.env` if it exists; variables already set in the environment win.

| Command | What it does |
|---|---|
| `migrate` (or `npm run business:migrate`) | Creates or upgrades the control database, then upgrades every ACTIVE/PAUSED tenant that is behind |
| `list` | Table of tenants: slug, status, database, user, schema version, last error |
| `create-tenant <slug> "<name>" [--by <userId>]` | Creates the tenant row, `biz_<slug>`, `t_<slug>`, applies the schema and checks the user can connect |
| `retry-tenant <slug>` | Re-runs every setup step for a FAILED tenant. Safe to repeat. Also resets the tenant user's password to the stored one |
| `drop-tenant <slug> --yes` | **Permanently deletes** the tenant database, its MySQL user and its control rows. No undo |
| `sync-slots` | Runs the booking jobs once now: creates missing slots for every active business, removes past free slots, completes ended bookings, releases expired holds |

**Slug rules:** 3–30 characters, starts with a letter, only `a-z 0-9 _`. Example: `arena_one` → database `biz_arena_one`, user `t_arena_one`.

---

## 6. Every app start

When `BUSINESS_AUTOMATION_ENABLED` is not `false`, the server:
1. creates `wa_akg_business` if it's missing and applies new control migrations;
2. upgrades every ACTIVE/PAUSED tenant whose schema version is behind.

3. starts the booking jobs (log: `Booking jobs scheduled`):
   - **every minute:** a held slot whose hold time ran out is freed again (booking → `EXPIRED`), unless the customer already sent a payment that is waiting for verification. Then due WhatsApp messages are sent (booking reminders, "your hold expired"). If the number is offline they wait; a reminder for a booking that already started is dropped;
   - **every hour at :05, and once at start:** creates the slots for each business's booking window (today + "book up to N days ahead"), deletes free slots that are already past, and marks finished confirmed bookings `COMPLETED`.

A failure here is logged (`[Business] ...`) and does **not** stop the app. Fix the cause, then run `migrate` or restart.

Slots are stored in UTC and generated in the **tenant's time zone** (set in the wizard). Changing prices or hours later only affects slots created afterwards (editing comes in phase 6).

---

## 7. Putting a WhatsApp number into business mode

A number in **BUSINESS** mode stores no contacts, chats or groups in `wa_akg`, and nobody can see that data in the dashboard (SUPERADMIN included). Switching to business mode **deletes** that number's existing messages, contacts, groups, labels, scheduled messages, auto-replies, stories, webhooks, broadcasts and media files. The WhatsApp login itself is kept.

SUPERADMIN only:

```bash
# to BUSINESS (purges data; confirm is required)
curl -X PUT http://localhost:3000/api/sessions/<sessionId>/mode \
  -H "Content-Type: application/json" -b "<your login cookie>" \
  -d '{"mode":"BUSINESS","confirm":true}'

# back to PERSONAL (nothing is restored; it starts collecting again)
curl -X PUT http://localhost:3000/api/sessions/<sessionId>/mode \
  -H "Content-Type: application/json" -b "<your login cookie>" \
  -d '{"mode":"PERSONAL"}'
```

The session restarts automatically. The dashboard wizard (§7a) does this for you when it links a number to a tenant.

`drop-tenant` does **not** switch linked numbers back to PERSONAL. Do that yourself if you want to reuse the number privately.

---

## 7a. Creating tenants and businesses from the dashboard

SUPERADMIN only: **Sidebar → Business → Business Automation** (`/dashboard/business`).

1. **New tenant** → choose the business type → fill in the client (tenant), the business and the WhatsApp number → configuration → review.
   - The WhatsApp list shows only **sessions you own** that aren't linked to another tenant. Create and connect the session first under Sessions.
   - A personal session is switched to business mode, and its stored chats and contacts are **deleted** (you must tick the confirmation).
2. **Automate** runs these steps on the server, with live progress:
   create database → create database user → create tables → check access → link WhatsApp number → register business → save facilities, hours, pricing, payments and messages → generate bookable time slots.
   You can leave the page; the run keeps going.
3. If a step fails, the error is shown next to it. Fix the cause, then click **Retry**. Retry runs the same run again with the same data, and every step is safe to repeat.
4. The tenant page (`/dashboard/business/<id>`) shows its numbers, businesses (with entry codes), setup history, and these actions: **Add business**, **Pause/Resume**, **Retry**, **Delete**. Delete requires typing the slug, and can switch the numbers back to personal mode.

**One number, several businesses:** add a second business on the same number with a different entry code. Customers start with `wa.me/<number>?text=<ENTRY CODE>`.

### Editing after setup

- **Client** (tenant page → Details → **Edit**):
  - You can change the client name (venue or company), the owner/contact name, the owner's WhatsApp phone, the email and the notes.
  - By default the owner entry in every business's staff list follows the new name and phone, so alerts and OK/NO commands move to the new phone. Untick the option to leave the staff lists alone.
- **Business** (tenant page → pencil icon next to a business). Each card saves on its own.
  - **Business:**
    - **Name and pause/resume.** Pausing one business keeps the others on the same number working.
    - **Entry code.** Old `wa.me` links with the previous code stop picking this business.
    - **WhatsApp number.** Moving the business to a personal session switches that session to business mode and deletes its stored chats; you must tick the confirmation. Customers then message the new number. Chats with the old number stay in the client's history.
  - **Venue details:** phone, address, city, Google Maps link, payment instructions, policies.
  - **Staff:** add, edit or remove numbers. You choose per number whether it gets alerts and whether it can approve payments.
  - **Payment methods:** add or remove them, set account details, switch them on or off. Cash at venue enables the customer's `cash` reply.
  - **Booking rules:**
    - hold time, max slots per booking, minimum notice and reminder time;
    - bookable days ahead, where slots are added or removed right away.
  - **Courts:** rename them, or switch one off to hide it from customers; its existing bookings stay.
- **Phone numbers** must be in international format with the country code, e.g. `+923001234567`. They are stored as digits. A local `0300…` number is rejected because WhatsApp alerts can't reach it.
- **Not editable** after setup:
  - the database slug, time zone and currency;
  - slot length, buffer, opening hours and prices.

  These would change slots that are already generated or booked. They belong to the business dashboard (phase 6).
- **Unused numbers:** when no business uses a linked number any more, an unlink icon appears next to it. Unlinking can switch it back to personal mode.

---

## 7b. The WhatsApp booking bot

As soon as a number in business mode is **connected** (scan the QR under Sessions), the bot answers 1:1 chats. Groups, status updates and channels are ignored. Everything is stored only in the tenant's own database.

**Which business answers** (when one number serves several):
1. The first word is a business's entry code (the `wa.me/...?text=CODE` link): that business.
2. The customer already has an open conversation (in the last 30 min): the same business.
3. They talked to a business before: "Welcome back! Continue with X? 1 Yes / 2 Choose another venue".
4. Otherwise: "Which venue? 1. … 2. …". With one business on the number, it's picked directly.

**Customer flow** (numbered text menus, so they work on every phone):
`hi` → welcome + 1 Book / 2 My bookings / 3 Talk to us → court → day (1 today, 2 tomorrow, or a date like `12/12`) → free slots with prices (reply `3`, or `3-4` for a longer game; `more`, `back`) → the slots are **held** → 1 Confirm / 2 Cancel → payment instructions + booking code → the customer sends the **payment screenshot** → "we received your payment proof".
Paying at the venue: if the business accepts cash, the customer replies `cash`. Staff then approve, and the hold is extended by at least an hour meanwhile. A cash-only business goes straight to that.
Any time: `menu`, `book`, `my bookings`, `cancel BK-XXXXX` (only unpaid bookings are cancelled directly; for confirmed ones the staff get a cancellation request), `help`, `agent` (a person takes over).

**Staff** = the phone numbers in the business's staff list (the wizard adds the client's contact phone as OWNER, so **enter it in international format, e.g. +923001234567**). They get WhatsApp alerts from the business number: payment screenshots, pay-at-venue requests, cancellation requests, "wants to talk to someone". They reply to the business number:

| Command | Effect |
|---|---|
| `OK BK-XXXXX` | Payment checked: payment verified, booking confirmed (paid / partly paid). Without a payment (pay at venue): confirmed as unpaid. The customer is told |
| `NO BK-XXXXX reason` | Rejects the pending payment (the customer can send a new one; the hold is extended), or cancels the booking. The customer gets the reason |
| `TODAY` | Today's bookings |
| `STAFF` | Command list |

The owner can also type these commands in the business number's own **"Message yourself"** chat.

**When the owner replies from the phone** in a customer's chat, the reply is saved in the tenant chat copy, and the bot stops answering that customer for 12 hours, or until the customer types `menu`.

**Paused tenant:** the bot doesn't answer and stores nothing.

Messages a customer sends before a venue is chosen (only the first message, on a shared number) aren't stored, because there is no business to store them under yet.

API (all SUPERADMIN, also usable with the `x-api-key` header):

| Method | Path | |
|---|---|---|
| GET / POST | `/api/business/tenants` | list / create tenant + first business (202, returns `runId`) |
| GET / PATCH / DELETE | `/api/business/tenants/:id` | detail / pause, resume, edit / delete (`{confirmSlug, releaseSessions}`) |
| POST | `/api/business/tenants/:id/businesses` | add a business (202) |
| POST | `/api/business/tenants/:id/retry` | retry the latest failed run (202) |
| GET | `/api/business/runs/:runId` | run progress |
| GET | `/api/business/sessions[?tenantId=]` | WhatsApp sessions you can link |
| GET | `/api/business/businesses/:bid/slots?date=YYYY-MM-DD&days=1&facilityId=` | availability: slots with price and status (`AVAILABLE`, `HELD`, `BOOKED`, `BLOCKED`), 1–7 days, default today |

---

## 7c. Business portal (owners and staff)

A separate web app where each client's owner and staff log in to see their own business only. It runs as
its own Docker service (`portal`, port `PORTAL_PORT`, default 3001). It has **no access** to WA-AKG's database,
admin users or WhatsApp sessions. It sends WhatsApp messages only through WA-AKG's private endpoint, using
a shared secret.

**Setup (once)**
1. In `.env`:
   - Set `PORTAL_INTERNAL_SECRET` to a long random value (`openssl rand -base64 32`). Both containers read it.
   - Make sure `ENCRYPTION_KEY` is set. The portal needs it to open tenant databases and does **not** fall
     back to `AUTH_SECRET`.
2. `docker compose up -d --build`. This starts `wa-akg-portal` next to the app, and the app adds the portal
   tables to the control database on start.
3. Put it behind https, e.g. `portal.yourdomain.com` → `127.0.0.1:3001` in your reverse proxy (pass
   `X-Forwarded-Proto` and `X-Forwarded-Host`).

**Who can log in:** every phone on a business's staff list (Business page → Staff, and the client's
owner phone). Logins are created automatically after setup, after staff edits, and every hour. Removing
someone from the staff list ends their access at once.

**Logging in:**
- The user enters their WhatsApp number and gets a 6-digit code from the venue's own bot number. The code
  expires after 5 minutes and allows 5 tries.
- Once logged in, they can set a **password** on *My account*. It's for when the bot number is offline.
  5 wrong passwords lock the account for 15 minutes.
- Sessions last 7 days. Under *My account → Devices*, users can log out one device or all of them.

**What each role sees**

| | Owner | Manager | Reception |
|---|---|---|---|
| Overview, bookings | ✓ | ✓ | ✓ |
| Approve payments | ✓ | if allowed | if allowed |
| Customers, chats, analytics, revenue | ✓ | ✓ | – |
| Staff & settings | ✓ | – | – |

**Available now (6a):** login, roles, today's overview (bookings, revenue, payments to check, chats, new
customers, next bookings) and the account page.

**Next:** bookings grid and list (6b), customers and chats (6c), analytics (6d).

**Local development:** `npm run portal:dev` (port 3001). Set `BUSINESS_DATABASE_URL`, `ENCRYPTION_KEY`,
`WA_AKG_INTERNAL_URL=http://localhost:3000` and `PORTAL_INTERNAL_SECRET` in the shell.

---

## 8. Changing a business schema (developers)

Never edit a migration file that has already been applied. The runner checks each file's checksum and stops with `Migration X was modified after being applied`.

Example for the tenant schema:

```bash
# 1. edit prisma/business/tenant.prisma
# 2. generate the SQL against a tenant DB that is at the current version
npx prisma migrate diff \
  --from-url "mysql://root:PASS@localhost:3306/biz_<some_tenant>" \
  --to-schema-datamodel prisma/business/tenant.prisma --script \
  > prisma/business/tenant-migrations/0002_<short_name>.sql
# 3. review the SQL, then
npm run db:generate && npm run business:migrate
```

For the control database, use `prisma/business/control.prisma`, `wa_akg_business` and `control-migrations/`. File names must match `NNNN_lowercase_name.sql`.

---

## 8a. Testing the booking engine (developers)

`npm test` runs the unit tests. The row-locking tests (20 customers grabbing the same slot at once, holds, payments, expiry) and the full WhatsApp flow test (two businesses on one number, fake WhatsApp connection) need a **throwaway** MySQL and are skipped otherwise:

```bash
docker run -d --name biz-test -e MYSQL_ROOT_PASSWORD=testpw -p 127.0.0.1:33309:3306 mysql:8.0
BUSINESS_TEST_MYSQL_URL="mysql://root:testpw@127.0.0.1:33309/mysql" \
  npx tsx --test --test-force-exit src/lib/__tests__/business-booking-db.test.ts src/lib/__tests__/business-whatsapp-db.test.ts \
  src/lib/__tests__/business-editing-db.test.ts src/lib/__tests__/business-portal-db.test.ts
docker rm -f biz-test
```

Never point `BUSINESS_TEST_MYSQL_URL` at a real server.

---

## 9. Backups

- Back up `wa_akg`, `wa_akg_business` **and every `biz_*` database** (`mysqldump --databases wa_akg wa_akg_business $(...biz_*)`, or the whole MySQL volume).
- Keep the `ENCRYPTION_KEY` (or `AUTH_SECRET`) value with the backup, otherwise the restored tenants can't be opened.
- MySQL users (`t_*`) live in the `mysql` system database. After restoring onto a fresh server, run `retry-tenant <slug>` for each tenant to recreate its user.

---

## 10. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Tenant slug must be 3–30 chars...` | Slug is invalid, see §5 |
| `Unique constraint failed ... slug` | Tenant already exists, check with `list` |
| Tenant stuck `FAILED` | `list` shows `lastError`. Fix it, then `retry-tenant <slug>` |
| `Failed to decrypt data payload` | Encryption key changed (§3.1). Put the old key back |
| `Access denied ... CREATE USER` | `BUSINESS_DB_ADMIN_URL` login lacks rights (§3.2) |
| `Migration X was modified after being applied` | A migration file was edited. Restore it from git and add a new file instead |
| `Another provisioning run is already in progress` | Wait for it to finish. If the app restarted mid-run, click **Retry** (the interrupted run is marked failed) |
| Wizard shows no WhatsApp sessions | Only sessions **you own** and not linked to another tenant are listed |
| `Cannot find module '.../src/generated/...'` | Run `npm run db:generate` |
| A business has no slots | Tenant must be `ACTIVE` (paused tenants get no new slots). Run `sync-slots` and check the logs. A closed day or a duration longer than the opening hours gives no slots |
| Slot times look shifted by some hours | The tenant's time zone is wrong (control DB `tenants.timezone`) |
| Bot doesn't answer | The number must be connected and in business mode, the tenant `ACTIVE`, and the business `ACTIVE`. After pausing/resuming it can take up to 30 s. If the owner replied from the phone, the bot is quiet for that customer for 12 h (customer types `menu` to bring it back) |
| Staff don't get alerts / `OK BK-…` is treated as a customer message | The staff phone number must match the staff list (international format; the last 10 digits are compared). `OK`/`NO` also need "can verify payments" (the OWNER has it) |
| Reminders not arriving | They're sent from the number while it's connected; check `notifications_queue.status` / `lastError` in the tenant DB |
| Want to turn it all off | `BUSINESS_AUTOMATION_ENABLED=false` and restart |
