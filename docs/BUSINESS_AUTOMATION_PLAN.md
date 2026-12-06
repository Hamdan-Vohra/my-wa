# Business Automation Module — Implementation Plan

Status: **v3, all decisions made; Phases 1–5 implemented** (P3–P5: 2026-12-05); Phase 6 business portal designed (§19), 6a implemented (2026-12-06). First business type:
**Sports Indoor / Ground Booking** (24/7 slots).

## 0. Decisions (from review)

| # | Decision |
|---|---|
| D1 | Each tenant database has its **own MySQL user** (least privilege). |
| D2 | One WhatsApp number can serve **several businesses**. Tenant → 1..N WA sessions; Business → exactly 1 WA session (many businesses : one session). Customers (contacts) of a business keep their own per-business details. |
| D3 | Payments: **manual verification** in v1; gateway after v1. |
| D4 | Each tenant keeps its **own copy** of chats/messages in its own DB. |
| D5 | Only **SUPERADMIN** can create/manage tenants and businesses. |
| D6 | **Privacy:** for business sessions, contacts / chats / messages / groups / labels / broadcast are disabled in the generic WA-AKG UI and API. SUPERADMIN sees raw WhatsApp data only for sessions they own (personal sessions). |

---

## 1. Domain model

```
Tenant (client organisation)                       ── own DB biz_<tenant>, own MySQL user
 ├── WA sessions (1..N)  ── a session belongs to exactly one tenant
 └── Businesses (1..N)   ── each business uses exactly one of the tenant's sessions
        └── facilities, slots, pricing, customers, bookings, conversations …
```

Example: tenant "Goal Group" has one number (+92 300 …) serving "Goal Arena
DHA" and "Goal Arena Gulberg", plus a second number serving "Goal Padel Club".

A session is **never shared across tenants**: tenant A's customers' messages
must never land in a place tenant B can see.

### Routing an incoming message when one number serves several businesses
Resolved in this order:
1. **Deep-link code**: every business has a short `entry_code` (e.g. `ARENA1`).
   Its share link is `wa.me/<number>?text=ARENA1`, so the first message
   identifies the business.
2. **Active conversation**: the customer has an open (not idle/expired)
   conversation with one business on this session → continue it.
3. **Last business** the customer booked with on this session (asked to
   confirm: "Continue with Goal Arena DHA? / Choose another").
4. Otherwise: list message "Which venue?" with the session's businesses.
   With a single business on the session, it is picked directly.

The routing pointer (`session_routes`, below) lives in the tenant DB, so it
stays inside the tenant.

---

## 2. Databases

```
MySQL server
├── wa_akg               existing app DB (users, sessions …)          Prisma client #1 (existing)
├── wa_akg_business      control plane: tenants, businesses, links    Prisma client #2
└── biz_<tenant_slug>    one per tenant, own MySQL user t_<slug>       Prisma client #3 (per-tenant URL)
```

### 2.1 Credentials (D1)
* `BUSINESS_DATABASE_URL`: app user for `wa_akg_business` (DML only).
* `BUSINESS_PROVISIONER_URL`: privileged user, used **only** by the
  provisioner and migration runner (`CREATE DATABASE`, `CREATE USER`,
  `GRANT`, DDL). Never used for normal request handling.
* Per tenant, the provisioner creates `'t_<slug>'@'%'` with a random 32-char
  password and grants `SELECT, INSERT, UPDATE, DELETE` on `biz_<slug>.*` only.
  The password is stored **encrypted** (`src/lib/crypto.ts` `encryptData`) in
  `tenants.db_password_enc`.
* Tenant DDL (create/upgrade) runs through the provisioner connection. The
  runtime tenant user cannot alter the schema.
* Deleting a tenant: `DROP USER`, then `DROP DATABASE` (SUPERADMIN, typed
  confirmation).

### 2.2 Prisma layout
* `prisma/business/control.prisma` → output `node_modules/.prisma/business-control`
* `prisma/business/tenant.prisma` → output `node_modules/.prisma/business-tenant`
* Tenant SQL is generated with `prisma migrate diff --from-empty
  --to-schema-datamodel prisma/business/tenant.prisma --script` and kept as
  `prisma/business/tenant-migrations/0001_init.sql`, `0002_…`.
* `tenant-db.ts`: `getTenantClient(tenantId)` builds the URL from the
  decrypted credentials and caches clients in an LRU (cap 50, idle disconnect
  after 10 min).
* `package.json`: `db:push` and the Docker `CMD` also generate both new
  clients and run `scripts/business-migrate.ts`. That script pushes the control
  schema and applies pending tenant migrations to every tenant (idempotent;
  version stored in `tenants.schema_version`).

---

## 3. Control-plane schema (`wa_akg_business`)

**`tenants`**
`id, slug (unique, [a-z0-9_]{3,40}), name, status (PROVISIONING | ACTIVE |
PAUSED | FAILED | ARCHIVED), db_name (unique), db_user, db_password_enc,
schema_version, timezone, currency, contact_name, contact_phone,
contact_email, notes, last_error, created_by (wa_akg User.id), created_at,
updated_at`

**`tenant_sessions`**: links WA sessions to a tenant (D2)
`id, tenant_id, wa_session_id (unique → a session belongs to one tenant),
label, created_at`

**`businesses`**
`id, tenant_id, tenant_session_id (the number this business replies on),
business_type (SPORTS_BOOKING), name, slug, entry_code (unique per session),
status (ACTIVE | PAUSED), created_at, updated_at`
unique `(tenant_id, slug)`, unique `(tenant_session_id, entry_code)`

**`provisioning_runs`** + **`provisioning_steps`**: the progress shown in the UI
`run: id, tenant_id, business_id null, kind (CREATE_TENANT | ADD_BUSINESS |
MIGRATE), status, started_at, finished_at`
`step: id, run_id, step_key, status (PENDING | RUNNING | OK | FAILED), message, at`

Business types stay a code registry (`src/modules/business/types/*`), not a table.

---

## 4. Tenant schema (`biz_<tenant>`)

Every business-owned table carries `business_id`. Customers are per business
(D2: "specific details" per business), so the same phone number gets
separate customer rows in two businesses.

**Setup**
* `business_profile`: `business_id (PK), description, address, city,
  map_url, phone, logo_url, amenities json, policies_text, payment_instructions,
  updated_at`
* `facilities`: `id, business_id, name, sport (FUTSAL | CRICKET | PADEL |
  BADMINTON | TENNIS | BASKETBALL | OTHER), surface, is_indoor, capacity,
  is_active, sort_order`
* `operating_hours`: `id, business_id, facility_id null, day_of_week, open_time,
  close_time, is_closed` (no rows = 24/7)
* `slot_settings`: `business_id (PK), slot_duration_min, buffer_min,
  min_advance_min, max_advance_days, max_slots_per_booking, hold_timeout_min,
  reminder_before_min`
* `pricing_rules`: `id, business_id, facility_id null, name, day_of_week null,
  start_time, end_time, price_per_slot, priority, is_active`
* `payment_methods`: `id, business_id, method (CASH | BANK_TRANSFER |
  JAZZCASH | EASYPAISA | CARD | OTHER), account_title, account_number, is_active`
* `blackout_dates`: `id, business_id, facility_id null, starts_at, ends_at, reason`

**Slots & bookings**
* `slots`: `id, business_id, facility_id, starts_at, ends_at, price, status
  (AVAILABLE | HELD | BOOKED | BLOCKED), booking_id null, held_until null`.
  Unique `(facility_id, starts_at)`; index `(business_id, status, starts_at)`.
  Booking does `SELECT … FOR UPDATE` on the slot rows, so the same slot can't
  be booked twice.
* `customers`: `id, business_id, wa_jid, phone, name, email, notes,
  total_bookings, no_show_count, is_blocked, created_at, last_seen_at`;
  unique `(business_id, wa_jid)`
* `bookings`: `id, business_id, booking_code (unique), customer_id,
  facility_id, starts_at, ends_at, slot_count, players, status (PENDING |
  CONFIRMED | CANCELLED | COMPLETED | NO_SHOW | EXPIRED), source (WHATSAPP |
  DASHBOARD | WALK_IN), total_amount, discount_amount, payment_status (UNPAID |
  PARTIAL | PAID | REFUNDED), notes, cancelled_reason, created_at, updated_at`
* `payments` (D3, manual): `id, booking_id, amount, method, reference,
  proof_media_path null, status (PENDING | VERIFIED | REJECTED), submitted_at,
  verified_by null, verified_at null, reject_reason`

**Conversations (D4: tenant's own copy)**
* `session_routes`: `wa_session_id, wa_jid, business_id, updated_at`. Which
  business a customer is currently talking to on a shared number (§1).
* `conversations`: `id, business_id, customer_id, wa_session_id, state (IDLE |
  CHOOSING_FACILITY | CHOOSING_DATE | CHOOSING_SLOT | CONFIRMING |
  AWAITING_PAYMENT | HUMAN_HANDOFF), context json, expires_at,
  last_message_at, created_at`
* `chat_messages`: `id, conversation_id, wa_message_id null, direction (IN |
  OUT), sender (CUSTOMER | BOT | STAFF), type (TEXT | BUTTON_REPLY |
  LIST_REPLY | IMAGE | DOCUMENT | OTHER), body, payload json, media_path null,
  created_at`
* `message_templates`: `id, business_id, key (WELCOME | CHOOSE_BUSINESS |
  BOOKING_HELD | BOOKING_CONFIRMED | PAYMENT_RECEIVED | PAYMENT_REJECTED |
  REMINDER | CANCELLED | EXPIRED | HANDOFF), body, is_active`
* `notifications_queue`: `id, business_id, booking_id null, customer_id, type
  (REMINDER | PAYMENT_DUE | HOLD_EXPIRY | FOLLOW_UP), send_at, status, attempts,
  last_error, sent_at`

**Ops**
* `staff`: `id, business_id, name, phone, role (OWNER | MANAGER | RECEPTION),
  notify_on_booking, can_verify_payments`
* `audit_logs`: `id, business_id, actor, action, entity, entity_id, data json,
  created_at`

Deferred past v1: coupons, memberships/packages, recurring bookings,
tournaments, payment gateway (D3), client logins.

---

## 5. Privacy for business sessions (D6)

### 5.1 Session mode
Add to `wa_akg.Session`: `mode String @default("PERSONAL")` with values
`PERSONAL | BUSINESS`. It becomes `BUSINESS` when a session is linked to a
tenant, and goes back to `PERSONAL` only if it's unlinked (SUPERADMIN).

### 5.2 Stop collecting raw data (WhatsApp layer)
In `src/modules/whatsapp/instance.ts`, when `mode === BUSINESS`:
* `syncFullHistory: false`, `shouldSyncHistoryMessage: () => false` (line 71).
* **Do not bind** `bindSessionStore`, `bindContactSync` or `bindAutoReply`
  (lines 102, 105, 237). Bind `bindBusinessRouter(sock, sessionId)` instead.
  It:
  * ignores groups, status broadcasts and newsletters. The owner's own
    replies sent from the phone (`fromMe`) are **always** copied into the
    tenant conversation (sender `STAFF`);
  * routes per §1 and writes only the conversations it handles into the
    tenant DB (`chat_messages`). Nothing goes into `wa_akg.Message`,
    `Contact` or `Group`;
  * sends no generic webhooks and emits no `message.upsert` to socket.io rooms.
* Media (payment proofs) is saved under `uploads/tenants/<tenant>/…` and
  served only through tenant-checked routes.
* Linking an existing PERSONAL session: the wizard warns, then **purges** its
  `Contact`, `Message`, `Group`, `ChatLabel`/`Label`, `BroadcastLog` rows and
  media from `wa_akg` before the session switches to BUSINESS.

### 5.3 Access rules (API + socket)
Split `src/lib/session-access.ts` into two checks:
* `canManageSession(user, sessionId)`: connect, QR, logout, status, bot
  config. Same as today: SUPERADMIN can manage every session; others need
  owner or shared access.
* `canReadSessionData(user, sessionId)`: contacts, chats, messages,
  groups, labels, broadcast, media, message search, sending to arbitrary JIDs.
  * `BUSINESS` session → **denied for everyone** (403 `BUSINESS_SESSION`).
  * `PERSONAL` session → owner or shared users. SUPERADMIN gets **no
    bypass**: only sessions they own. This changes current behaviour, where
    SUPERADMIN reads every session.

73 API routes call `canAccessSession` today. Each is reassigned to one of the
two checks by route group:

| Route group | Check |
|---|---|
| `sessions/*` (qr, action, settings, bot-config, access) | manage |
| `chat/*`, `chats/*`, `contacts/*`, `groups/*`, `labels/*`, `messages/*` (incl. broadcast, search, download), `media/*` | data |

* `getAccessibleSessions`: for BUSINESS sessions, drop the `_count` of
  contacts/messages/groups and return `mode` and `tenantName`.
* socket.io `join-session` (`src/server/socket.ts:143`): BUSINESS sessions
  get only `connection.update`. Data events are never emitted for them (5.2).
* A regression test lists every route under the data groups and asserts each
  returns 403 for a BUSINESS session, so a new route can't miss the check.

### 5.4 UI
* `session-provider` exposes `mode`. When the selected session is BUSINESS,
  the Chat, Inbox, Contacts, Groups, Labels, Broadcast, Interactive and Sticker
  pages show a "Managed by Business Automation" placeholder instead of data.
* The sessions list shows a "Business · <tenant>" badge, and the QR/connect
  flow still works.
* The tenant's customer chats are visible only in the Business Automation
  section (SUPERADMIN, D5), read from the tenant DB.

---

## 6. Provisioning ("automate in one go")

**Create tenant + first business**: `POST /api/business/tenants`
1. Validate (zod: tenant fields + business-type config schema).
2. Insert `tenants` (PROVISIONING) and start a `provisioning_runs` row.
3. `CREATE DATABASE biz_<slug> CHARACTER SET utf8mb4`.
4. `CREATE USER t_<slug>` and `GRANT` DML on `biz_<slug>.*` (D1).
5. Apply tenant migrations.
6. Link WA session(s): `tenant_sessions`, purge raw data, set `Session.mode =
   BUSINESS`, restart the socket in business mode.
7. Insert the `businesses` row and seed the business (profile, facilities,
   hours, slot settings, pricing, payment methods, templates, staff).
8. Generate slots for `max_advance_days`.
9. Tenant → ACTIVE.

**Add business to an existing tenant**: `POST /api/business/tenants/:id/businesses`
runs steps 6 (only if a new session is chosen), 7, and 8.

Failures: the step is marked FAILED with the error, and the tenant/run is
FAILED. `POST …/retry` resumes from the failed step, since every step is
idempotent (`IF NOT EXISTS`, upserts).

The run happens in the background inside the server process. The UI follows
progress through socket.io (`business.provision`) and falls back to polling.

---

## 7. Background jobs (existing `node-cron`)
* Every minute: release expired HELD slots (status → AVAILABLE, booking →
  EXPIRED, customer notified); send due `notifications_queue` items.
* Nightly: extend slot window to `max_advance_days`, delete past AVAILABLE
  slots, mark past CONFIRMED bookings COMPLETED.
* Jobs loop over ACTIVE tenants, using each tenant's client.

---

## 8. WhatsApp booking flow (v1)

```
"hi" / entry code      → route to business (§1) → WELCOME + list: facility/sport
pick facility          → buttons: Today / Tomorrow / Pick date
pick date              → list: free slots with price (max 10 per page, "More")
pick slot(s)           → summary + [Confirm] [Cancel] → slots HELD (hold_timeout_min)
confirm                → booking PENDING + payment instructions → AWAITING_PAYMENT
customer sends proof   → payment PENDING, staff alerted on WhatsApp
staff verifies (dashboard, or replies "OK BK-7F3K") → CONFIRMED, customer notified
reminder_before_min    → reminder
anytime: "my bookings", "cancel BK-xxxx", "help", "agent" (→ HUMAN_HANDOFF)
```
Uses the existing interactive (button/list) support.

---

## 9. API (all SUPERADMIN, D5)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/business/types` | registry + config field metadata |
| GET / POST | `/api/business/tenants` | list / create + provision |
| GET / PATCH / DELETE | `/api/business/tenants/:id` | detail / pause-resume-edit / archive-drop |
| POST | `/api/business/tenants/:id/retry` | resume failed run |
| POST / DELETE | `/api/business/tenants/:id/sessions` | link / unlink WA session |
| GET / POST | `/api/business/tenants/:id/businesses` | list / add business |
| GET / PATCH | `/api/business/businesses/:bid` | detail / update config |
| GET | `/api/business/businesses/:bid/slots?date=` | availability grid |
| GET / POST / PATCH | `/api/business/businesses/:bid/bookings` | list / manual booking / status |
| POST | `/api/business/payments/:pid/verify` | verify / reject payment |
| GET | `/api/business/businesses/:bid/customers` | customers |
| GET | `/api/business/businesses/:bid/conversations[/:cid]` | tenant chat copy |

---

## 10. Dashboard

* Sidebar: **Business → Business Automation**, visible to SUPERADMIN only
  (`superadminOnly: true`).
* `/dashboard/business`: tenant list (status, sessions, businesses) + **New
  tenant**.
* Wizard: business type → tenant & business details → WA session(s) (pick
  from SUPERADMIN-owned/unlinked sessions, with a purge warning) →
  configuration → review → **Automate** (live step progress).
* `/dashboard/business/[tenantId]`: sessions, businesses, add business, run
  history.
* `/dashboard/business/b/[businessId]`: tabs for Bookings (day grid per
  facility), Payments to verify, Customers, Conversations, Settings.

---

## 11. Code layout

```
prisma/business/control.prisma
prisma/business/tenant.prisma
prisma/business/tenant-migrations/*.sql
scripts/business-migrate.ts
src/modules/business/
  control-db.ts          tenant-db.ts         provisioner.ts
  access.ts              (requireSuperadmin)
  router.ts              (bindBusinessRouter, §1 routing)
  jobs.ts
  types/registry.ts
  types/sports-booking/{config.schema.ts, seed.ts, slots.ts, pricing.ts, flow.ts, templates.ts}
src/app/api/business/**
src/app/dashboard/business/**
```

---

## 12. Delivery phases

| Phase | Scope | Done when |
|---|---|---|
| **P1 Privacy** | `Session.mode`, access split (§5.3), WA layer gating (§5.2), UI placeholders, route regression test | BUSINESS session stores nothing in `wa_akg` and every data route returns 403 |
| **P2 Data layer** | control + tenant Prisma schemas, provisioner (DB + user + grants + migrations), migrate script, Docker/compose env | can create, upgrade, and drop a tenant DB from a script |
| **P3 Provisioning API + wizard** | tenants/businesses API, run/steps, connect the existing wizard UI, tenant detail page | Automate creates a working tenant end to end |
| **P4 Booking engine** | slots, pricing, holds with row locks, jobs (§7) | unit tests for slot generation, pricing, and parallel booking of the same slot |
| **P5 WhatsApp flow** | router + flow (§1, §8), templates, staff alerts, manual payment verification | full booking over WhatsApp on a shared number with 2 businesses |
| **P6 Business portal** | separate service for owners/staff (§19): 6a login + roles, 6b bookings grid/list + payments, 6c customers + chats, 6d analytics | owner/staff can run a day from the portal |
| **P7 Booking prompts** | automatic WhatsApp prompts from booking patterns, opt-out, limits (§19.7) | regulars get a prompt for their usual slot, nobody else |

P1 is independent of the rest and fixes the privacy issue immediately, so I
suggest shipping it first.

---

## 13. Resolved questions

1. SUPERADMIN loses the read bypass for other users' PERSONAL sessions: **yes**.
2. Linking a session that already has data: **purge** it.
3. No client dashboard logins in v1: **OK**.
4. Owner replies sent from the phone: **always** copied into the tenant conversation.

## 14. Phase 1 implementation notes

* `Session.mode` (`PERSONAL` default). Applied by `prisma db push` on container start.
* `src/lib/session-access.ts`: `canReadSessionData`, `canUseSessionMessaging`,
  `getSessionMode`. `getAccessibleSessions` returns `canReadData` per session.
* Routes: 64 data route files now use `canReadSessionData`, and autoreplies
  use `canUseSessionMessaging`. Guarded by `src/lib/__tests__/session-privacy.test.ts`.
* Media manager lists only the caller's own PERSONAL sessions' files.
* socket.io: data readers join `<sessionId>`; others join `<sessionId>:status`
  (connection/QR events only) — `src/lib/socket-rooms.ts`.
* WhatsApp instance in BUSINESS mode: no history sync, no store/contact/group
  sync, no auto-reply/bot commands/webhooks; `bindBusinessRouter` stub
  (`src/modules/business/router.ts`) until Phase 5.
* `PUT /api/sessions/{id}/mode` (SUPERADMIN, `confirm: true` for BUSINESS) →
  `setSessionMode`: stops the socket, flips the mode, purges raw data + media,
  then restarts. The Phase 3 provisioner will call the same function when it
  links a session to a tenant.
* UI: `SessionGuard access="data" | "messaging" | "manage"` shows a
  placeholder on data pages for BUSINESS / non-readable sessions.

## 15. Phase 2 implementation notes

* Schemas: `prisma/business/control.prisma`, `prisma/business/tenant.prisma`;
  clients generated to `src/generated/business-{control,tenant}` (git-ignored,
  `npm run db:generate` builds all three clients; the Dockerfile uses it).
* Schema changes from the draft:
  * no `booking_slots` join table: a multi-slot booking is the set of `slots`
    rows sharing one `bookingId`;
  * times of day are stored as minutes from midnight (`openMinute`,
    `startMinute` …), and instants are UTC `DateTime`;
  * tenant slug is 3–30 chars and must start with a letter, so the MySQL user
    `t_<slug>` fits the 32-char limit.
* Migrations are plain SQL files in `prisma/business/{control,tenant}-migrations/`
  (first one generated with `prisma migrate diff --from-empty`). Each database
  records applied files and checksums in a `_migrations` table, and editing an
  applied file is an error.
* `src/modules/business/db/`:
  * `config.ts`: connection URLs (defaults derive from `DATABASE_URL`);
  * `clients.ts`: control client, short-lived admin client, per-tenant LRU cache;
  * `migrator.ts`: the migration runner above;
  * `provisioner.ts`: `ensureControlPlane`, `createTenant`, `retryTenant`,
    `migrateTenant`, `migrateAll`, `dropTenant`, with every run and step
    recorded in `provisioning_runs` / `provisioning_steps`.
* Tenant DB user: `GRANT SELECT, INSERT, UPDATE, DELETE ON biz_<slug>.*` only;
  password random (32 chars), stored AES-256-GCM encrypted (`ENCRYPTION_KEY`,
  falling back to `AUTH_SECRET`).
* Server start runs `migrateAll()` (non-fatal; disable with
  `BUSINESS_AUTOMATION_ENABLED=false`).
* CLI: `npx tsx scripts/business-db.ts migrate | list | create-tenant |
  retry-tenant | drop-tenant --yes`.
* Verified on a disposable MySQL 8.0: create, duplicate/invalid slug rejected,
  tenant user denied DDL, other tenants' DBs, the control plane and
  `mysql.user`; upgrade with a 0002 migration across tenants; modified-migration
  detection; retry after the tenant user was removed; drop removes the DB and user.

---

## 16. Phase 3 implementation notes

* **Control migration `0002_run_input_step_order.sql`:** `provisioning_runs.input` (the validated request, so Retry replays it) and `provisioning_steps.position` (display order). `omitApi` preview is enabled so `dbPasswordEnc` never leaves the API.
* **Code:**
  * `requests.ts` (zod request schemas, client-safe)
  * `provisioning.ts` (orchestrator: `startCreateTenant`, `startAddBusiness`, `retryLatestRun`, `deleteTenant`, `eligibleSessions`)
  * `types/sports-booking/{config,seed,templates}.ts`, `types/registry.ts`
  * `steps.ts` (client-safe step labels)
  * `api.ts` (`superadminRoute` wrapper)
  * `db/provisioner.ts` is split into `beginRun` (creates the run, takes the per-tenant lock) and `runSteps`. The lock lives on `globalThis`, so the custom server and Next.js route modules share it.
* **Steps:** `create_database`, `create_db_user`, `apply_migrations`, `verify_tenant_access`, `link_session`, `create_business`, `seed_business`. Add-business runs only the last three.
* **Runs:** they execute in the background inside the server process, and the UI polls `GET /api/business/runs/:id` every second. Socket progress was not needed.
* **Retry:** re-runs the latest run with its stored input. A run left RUNNING by a restart is marked FAILED ("Interrupted") first.
* **Seeding:**
  * Replaces the setup rows of the business in one transaction, so retries are safe.
  * Open 24/7 means no `operating_hours` rows.
  * Pricing: off-peak 00:00–24:00 at priority 0, peak at 10 (may cross midnight), weekend (Sat and Sun) all day at 20.
  * The contact becomes the OWNER staff member with `canVerifyPayments`.
  * 9 default message templates.
* **Eligible sessions:** sessions the SUPERADMIN owns, not linked to another tenant. An entry code must be unique per number, which is pre-checked.
* **Not in P3:**
  * slot generation (P4);
  * `GET /api/business/types`, since the registry is static in the wizard;
  * unlinking a single session, or editing a business after creation (P6);
  * i18n of the business pages (English only for now).
* **Verified on a disposable MySQL with the production build:**
  * auth: 401 / 403 / 200;
  * validation errors and session ownership;
  * create (7 steps, data checked in `biz_*`);
  * duplicate slug / business slug / entry code rejected;
  * a second business on the same number, and a third on a second number;
  * pause / resume;
  * forced failure, fix, then Retry to ACTIVE;
  * delete with session release;
  * the live control DB matches `control.prisma` exactly.
* **Build note:** Turbopack warns that the generated Prisma clients cause whole-project file tracing. This is harmless. At runtime the clients resolve their engine from `process.cwd()/src/generated/*`, which works locally and in Docker (`/app`).


## 17. Phase 4 implementation notes

* Code: `src/modules/business/booking/`. `time.ts` (Intl time-zone math, no new dependency),
  `pricing.ts`, `slots.ts` (pure generation) and `engine.ts` (DB). `jobs.ts` schedules the jobs.
* Slot generation: no `operating_hours` rows means 24/7, and facility rows replace business-wide rows for that day.
  A close time at or before the open time runs past midnight. Slots start at opening and step by duration + buffer.
  A slot must end by closing time. Slots are created from now until local midnight after the last
  bookable day. Slots in a blackout are created `BLOCKED`. If a DST jump maps two wall times to one
  instant, only one slot is made. Inserts use `skipDuplicates` on `(facility_id, starts_at)`.
* Pricing: a rule that wraps past midnight counts its after-midnight part on the day it started.
  Higher priority wins, then a facility-specific rule. No match gives price 0.
* Holds: `holdSlots` locks the slot rows (`SELECT … FOR UPDATE ORDER BY id`) and checks that they are AVAILABLE,
  back to back on one facility (gap = buffer), within `max_slots_per_booking`, and start after now +
  `min_advance_min`, and that the customer is not blocked. It then creates a PENDING booking (`BK-XXXXX`, no 0/O/1/I/L, retried on a
  collision) and sets the slots HELD until now + `hold_timeout_min`. Lock order is always booking → slots.
* Manual payments (D3): `recordPayment` (slots must still be held), `verifyPayment` (PAID/PARTIAL, confirms
  a PENDING booking), `rejectPayment` (restarts the hold). A booking with a PENDING payment never expires.
  `confirmBooking` queues a REMINDER at start − `reminder_before_min`. `cancelBooking` frees the slots and
  cancels queued notifications.
* Jobs: holds every minute (ACTIVE + PAUSED tenants). Slots run hourly at :05 and once at startup instead of
  nightly, so downtime never leaves gaps. Each job skips a run while its previous run is still going.
  Queued notifications (`HOLD_EXPIRY`, `REMINDER`) are **sent in phase 5**.
* Provisioning step `generate_slots` was added after `seed_business` (create tenant and add business).
* API: `GET /api/business/businesses/:bid/slots`. CLI: `sync-slots`.
* Tests: 14 unit tests (`business-booking.test.ts`) and 9 MySQL tests (`business-booking-db.test.ts`, skipped without
  `BUSINESS_TEST_MYSQL_URL`). The MySQL tests cover 20 parallel holds of one slot (exactly 1 wins), overlapping 2-slot holds, expiry,
  and the payment, cancel and complete paths. They run as a DML-only user, like a real tenant.

## 18. Phase 5 implementation notes

* Code: `src/modules/business/whatsapp/`. `message.ts` parses Baileys messages, `format.ts` holds the pure text helpers,
  `runtime.ts` maps session → tenant and businesses (cached 30 s, cleared on provisioning, pause and delete),
  `conversation.ts` is the tenant chat copy, `flow.ts` the customer state machine, `staff.ts` the staff commands and alerts,
  `handler.ts` does routing and per-chat ordering, and `notifier.ts` sends the queue. `router.ts` builds a `WaPort` from the Baileys socket.
* **Numbered text menus instead of interactive buttons/lists**: Baileys native-flow buttons don't render on
  every client. Button and list replies are parsed anyway (their id is the menu number), so interactive menus can be added later
  without touching the flow.
* Routing follows §1. The "which venue / continue with X?" question is kept in memory (30 min), because no business
  exists yet to store it under. Only the first message before a venue is chosen goes unstored.
* Every bot message is sent with a pre-generated id (`generateMessageIDV2`) registered before sending. A fromMe
  upsert with an unknown id is the owner typing on the phone: it is stored as STAFF and the conversation goes to
  HUMAN_HANDOFF (12 h, or until the customer types "menu"). The self chat is for owner staff commands.
* Messages of one chat are processed strictly in order (promise chain per session + JID).
* Payments: a photo or document during AWAITING_PAYMENT (or for the latest unpaid booking) is saved to
  `BUSINESS_MEDIA_DIR/<tenant>/proofs/` (outside the served media folder, max 10 MB). It becomes `recordPayment(due)` and staff
  get the image. Pay-at-venue (`cash`) extends the hold to at least an hour and asks staff to approve. `OK` without a
  payment confirms as UNPAID.
* Staff are matched on the last 10 digits of `staff.phone`. OK/NO need `canVerifyPayments` for that business. Staff of
  another business on the same number can't act on its bookings.
* The notifier runs every minute after hold expiry and only for connected sessions. REMINDER is sent only for upcoming
  CONFIRMED bookings; HOLD_EXPIRY is dropped after 2 h; a row FAILS after 5 attempts.
* Tests: 9 unit tests (`business-whatsapp.test.ts`) and 11 MySQL flow tests (`business-whatsapp-db.test.ts`). The flow tests cover the venue
  question, a padel booking end to end with proof → staff OK, an entry-code pay-at-venue booking, a race for one slot,
  a rejected payment with reason followed by a customer cancel, continue/resume routing, owner phone replies with the
  handoff, bot-echo filtering, self-chat commands, the reminder sender, and silence while paused.
* Not covered automatically: a real WhatsApp connection (needs a phone). `socketPort` is thin: send with an id,
  download media, own JIDs.

---

## 19. Phase 6: business portal (design, 2026-12-06)

A separate web app for each client's **owner and staff**, apart from the WA-AKG admin dashboard
(which stays SUPERADMIN only).

### 19.1 Service

* `portal/` in this repo: its own Next.js app, Docker service `portal` and port (`PORTAL_PORT`, default 3001).
  It shares `node_modules` and the business modules (`src/modules/business/{db,booking,whatsapp/format}`)
  through the `@/` alias, and it has its own tsconfig, eslint rules and Dockerfile.
* It must **never import** `@/lib/prisma`, `@/lib/auth`, `@/modules/whatsapp/*` or `@/app/*`. ESLint
  enforces this with `no-restricted-imports`. The portal container also has no `DATABASE_URL`, so the WA-AKG
  database is unreachable.
* Data: the control DB (`BUSINESS_DATABASE_URL`, for accounts and sessions) and the tenant DBs (with the
  tenant credentials, decrypted with `ENCRYPTION_KEY`). A dedicated MySQL user for the portal is a
  follow-up.
* WhatsApp: the portal never holds a socket. It calls the main app's private endpoint
  `POST /api/internal/business/send` (header `x-portal-secret: PORTAL_INTERNAL_SECRET`, reached over the
  Docker network at `WA_AKG_INTERNAL_URL`). The main app sends only from a number linked to that business,
  and only to that business's **staff** (login codes, alerts) or **existing customers** (replies; later,
  prompts).

### 19.2 Accounts and login (decision: WhatsApp code + optional password)

* `portal_accounts` (control DB): one row per (tenant, phone), kept in sync with the staff lists of the
  tenant's businesses (`syncPortalAccounts`). It runs after setup, after staff or owner edits, and hourly.
  A phone with no staff row left is disabled, and its sessions are ended.
* Login:
  1. The user enters their phone and receives a 6-digit code on WhatsApp from their business's bot number
     (5 min expiry, 5 attempts, 1 code a minute and 5 an hour per phone). The answer is the same whether or
     not the phone is registered.
  2. **Password**, if the user has set one on their account page: for when the bot number is offline. After
     5 failed attempts in 15 min the account is locked for 15 min.
  3. A phone on the staff list of several clients picks the client after the code is checked; client
     names are never shown before that.
* Sessions: `portal_sessions` stores a random token's sha256 in an httpOnly, SameSite=Lax cookie (Secure
  behind https). Sessions last 7 days and can be logged out (one or all). On mutating requests, Origin
  must match the host.

### 19.3 Authorisation

The client comes from the session, never from the request. Each request re-reads the user's staff rows
(tenant DB, matched by phone), so removing someone from the staff list cuts access immediately.
Permissions apply per business:

| | Owner | Manager | Reception |
|---|---|---|---|
| Slot grid, booking list, walk-in booking, cancel, block slot | ✓ | ✓ | ✓ |
| Approve / reject payments | ✓ | if "approve payments" | if "approve payments" |
| Customers, chats (read + reply), analytics | ✓ | ✓ | – |
| Staff, venue settings, booking prompts | ✓ | – | – |

### 19.4 Bookings (6b)

* **Grid:** courts across × time down, for one day, in the client's time zone. Cells show free / held /
  booked / blocked, with customer and payment state.
* **List:** filters for date range, status, payment state, court and customer.
* Actions use the existing engine:
  * walk-in booking (`source = WALK_IN` / `DASHBOARD`);
  * confirm;
  * cancel;
  * approve or reject a payment;
  * block or unblock a slot.

  The customer is notified on WhatsApp through §19.1.

### 19.5 Customers and chats (6c)

* **Customers:** bookings, spend, last booking, usual day and hour, no-shows, blocked flag.
* **Chats:** the tenant's own conversation copy. A reply from the portal is sent through §19.1 and stored
  as STAFF, and the bot steps back for that customer (HUMAN_HANDOFF), the same as a reply from the phone.

### 19.6 Analytics (6d)

* Chats per day; how many turned into bookings.
* Bookings and revenue by day, week and month; cancellations, no-shows, expired holds.
* Occupancy per court (booked slots ÷ open slots); a day × hour heat map; average payment approval time.
* Everything is computed on request from the tenant DB, filtered by business and date range in the
  client's time zone. Pre-aggregation comes only if it gets slow.

### 19.7 Booking prompts (P7)

* A customer's **usual slot** is a (weekday, hour, court) they booked at least 3 times in the last 8 weeks.
  When that slot is free for next week and they haven't booked it, they get one prompt
  (e.g. "Your usual Friday 20:00 on Court 1 is free — reply 1 to book").
* Limits to protect the number from a WhatsApp ban:
  * only customers who chatted before;
  * a `stop` reply sets `marketingOptOut`;
  * at most 1 prompt per customer a week, and a daily cap per number;
  * sent only between 10:00 and 21:00 local;
  * the owner can switch prompts off.

### 19.8 Phase 6a implementation notes (2026-12-06)

* **Main app:**
  * Control migration `0003_portal.sql` adds `portal_accounts`, `portal_login_codes` and `portal_sessions`.
    `prisma migrate diff` shows no difference from `control.prisma`.
  * `src/modules/business/portal/`:
    * `permissions.ts` (role → permission table, `mergeAccess`);
    * `accounts.ts` (`syncPortalAccounts`, called from `seed_business`, `updateBusiness` with staff,
      `updateTenant` owner sync, and the hourly slot job);
    * `internal.ts` (shared-secret helpers).
  * `POST /api/internal/business/send`, allowed through `src/proxy.ts`. It sends only from a number linked
    to the business, only to its staff (STAFF) or existing customers (CUSTOMER), and tries businesses in
    order until one is connected.
  * `session-privacy.test.ts` classifies the `internal` group and checks every internal route verifies the
    secret and never imports `@/lib/prisma`.
* **Portal** (`portal/`, `npm run portal:dev|build|start`, `Dockerfile.portal`, compose service `portal`):
  * `src/lib/{session,auth,login,http,rate-limit,wa-akg,finish-login,overview}.ts`.
  * Pages: `/login`, `/` (business picker), `/b/[id]` (today), `/account`.
  * `portal/src/proxy.ts` must stay. Without it, Next.js picks up the repository's root `middleware.ts`
    (WA-AKG's NextAuth). This was caught while checking the build output.
  * ESLint `no-restricted-imports` keeps the portal away from `@/lib/prisma`, auth, the WhatsApp layer,
    provisioning and editing.
  * The root `tsconfig.json` excludes `portal/`; type-check the portal with `npm run portal:typecheck`.
* **Tests:**
  * unit: `business-portal.test.ts` (permissions, secret check, pending-cookie signing, limiter);
  * MySQL: `business-portal-db.test.ts` (7 tests: sync, code throttling, burn after 5 misses, offline
    fallback to the next client, instant revocation, password lockout, expiry, cascade).
  * An HTTP run of the built portal against a fake WA-AKG endpoint checked:
    * the login redirect, the Origin check and the generic answers;
    * code login, the HttpOnly cookie, and that each role sees its own menu;
    * a 404 for another client's business;
    * setting a password, logout and password login.
* **Not done yet:**
  * a dedicated MySQL user for the portal (it uses the control DB URL);
  * password reset when both WhatsApp and the password are unavailable (an admin can remove the password
    with `UPDATE portal_accounts SET passwordHash = NULL`);
  * 6b–6d.
