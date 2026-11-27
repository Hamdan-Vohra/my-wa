# Business Automation — Setup Guide

How to set up, run and maintain the Business Automation databases.
Design background: `docs/BUSINESS_AUTOMATION_PLAN.md`.

---

## 1. What gets created

| Thing | Name | Who creates it |
|---|---|---|
| Control database (tenants, businesses, setup runs) | `wa_akg_business` | App on startup, or `npm run business:migrate` |
| One database per tenant | `biz_<slug>` | `create-tenant` (later: the dashboard wizard) |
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

**Slug rules:** 3–30 characters, starts with a letter, only `a-z 0-9 _`. Example: `arena_one` → database `biz_arena_one`, user `t_arena_one`.

---

## 6. Every app start

When `BUSINESS_AUTOMATION_ENABLED` is not `false`, the server:
1. creates `wa_akg_business` if it's missing and applies new control migrations;
2. upgrades every ACTIVE/PAUSED tenant whose schema version is behind.

A failure here is logged (`[Business] ...`) and does **not** stop the app. Fix the cause, then run `migrate` or restart.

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

The session restarts automatically. (Phase 3 will do this from the dashboard when a number is linked to a tenant.)

`drop-tenant` does **not** switch linked numbers back to PERSONAL. Do that yourself if you want to reuse the number privately.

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
| `Another provisioning run is already in progress` | Wait for it to finish, or restart the app if it crashed mid-run |
| `Cannot find module '.../src/generated/...'` | Run `npm run db:generate` |
| Want to turn it all off | `BUSINESS_AUTOMATION_ENABLED=false` and restart |
