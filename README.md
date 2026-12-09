# HR Module

A standalone HR system for operators of any size and type. It is built to fold into HMC-OS later.

- **Attendance**
  - Staff clock in from their phone, with a geofence (an allowed circle around each site) and a face check.
  - ZKTeco devices can also send punches (ADMS push).
  - Shifts, flagged punches and day-by-day attendance.
- **Leave**: annual, sick, emergency and others, with balances, monthly accrual and carry-over.
- **Payroll**
  - Inputs, then calculation (HR), then approval by a second person (finance), then payslips.
  - Optional sending to USALI-12, the HMC-OS finance system.
- **HR requests**: letters, certificates, advances.
- **Performance**: mid-year and annual appraisals, KPI (key performance indicator) objectives, competencies.
- **Surveys**: engagement and pulse surveys, anonymous if wanted, with eNPS (employee Net Promoter Score).
- **Learning**: courses with video, document and link lessons; enrolment and completion.
- **Policies**: versioned documents that staff must acknowledge.
- **People**: profiles, contracts, allowances, documents and logins.
- **Dashboards** for each role: admin, executive, HR, manager, finance, employee.
- **Languages**: English and Arabic (right-to-left). All times are Cairo time.

Stack:

- Next.js 16 and React 19.
- PostgreSQL 16. Uploaded files are stored in the database too.
- Face matching runs in the browser with face-api.

Server sizing, network, devices and backups are in [docs/infrastructure-requirements.md](docs/infrastructure-requirements.md).

---

## Run on your own server (Docker)

```bash
cp .env.example .env
```

Edit `.env`: set `POSTGRES_PASSWORD`, `SESSION_SECRET`, `CRON_SECRET`, the company name, `APP_URL` and `ADMIN_*`.

```bash
docker compose up -d
```

```bash
docker compose exec app node scripts/seed-owner.mjs
```

The second command creates the first admin from `ADMIN_EMAIL` and `ADMIN_PASSWORD`.

The app is on port 3000. For HTTPS with an automatic certificate, set `HR_DOMAIN`, point the domain at the server, open ports 80 and 443, and run:

```bash
docker compose --profile https up -d
```

What runs:

| Service | Role |
|---|---|
| `db` | PostgreSQL 16; data in the `pgdata` volume |
| `app` | The web app. It applies database migrations every time it starts. |
| `cron` | Calls `/api/cron/daily` at 23:30 UTC: attendance recompute, leave accrual, biometric clean-up |
| `caddy` | Optional HTTPS front (profile `https`) |

To update, pull the new code, then:

```bash
docker compose up -d --build
```

### Backup and restore

Back up (this includes all uploaded files):

```bash
docker compose exec -T db pg_dump -U hr -Fc hr > hr-$(date +%F).dump
```

Restore into an empty database:

```bash
docker compose exec -T db pg_restore -U hr -d hr --clean --if-exists < hr-2026-12-01.dump
```

Run the backup every night from the host's crontab, and copy the files off the server.

## Run in the cloud (Vercel and Supabase)

1. Create a Supabase project in Frankfurt (`eu-central-1`). Copy its connection string; use the "session pooler" one.
2. Run the migrations once:

   ```bash
   DATABASE_URL=… npm run db:migrate
   ```

3. Create the first admin:

   ```bash
   DATABASE_URL=… ADMIN_EMAIL=… ADMIN_PASSWORD=… npm run db:seed
   ```

4. Import the repository into Vercel. Set the variables from `.env.example`, with `DATABASE_URL`, `MAX_UPLOAD_MB=4` and `COOKIE_SECURE=1`.
   - `vercel.json` runs the daily job at 23:30 UTC in the Frankfurt region.
   - Vercel sends `CRON_SECRET` with the job's request automatically.

## Develop

Needs Node 22 and a local PostgreSQL 16.

```bash
npm install
```

```bash
export DATABASE_URL=postgres://hr:hr@localhost:5432/hr_dev SESSION_SECRET=dev-secret-at-least-32-characters-long COOKIE_SECURE=0
```

```bash
npm run db:migrate
```

```bash
npm run dev
```

Checks:

```bash
npm run typecheck
```

```bash
npm test
```

```bash
node scripts/i18n-missing.mjs
```

- `npm test` runs the unit tests.
- `scripts/i18n-missing.mjs` checks that every English and Arabic key exists.

## Demo

This fills the database with a made-up company:

- 50 employees in 11 departments.
- Two sites: head office in New Cairo, and a resort in Hurghada.
- Three months of attendance, leave, payroll runs, appraisals, surveys, courses, policies and documents.

**`--reset` deletes all data first.** Use it only on a demo database.

```bash
DATABASE_URL=… npm run db:seed:demo -- --reset
```

Set `DEMO_MODE=1` to list the demo accounts on the sign-in page. All accounts use the password `Demo-2026!`.

| Account | Role | Sees |
|---|---|---|
| admin@demo.local | Admin | Everything, including settings and user roles |
| ceo@demo.local | Executive | Company dashboard: headcount, turnover, payroll cost, eNPS |
| hr@demo.local | HR | People, leave, attendance review, payroll calculation, appraisals, surveys, courses, policies |
| finance@demo.local | Finance | Payroll approval and payment, loans |
| ops.manager@demo.local | Manager | Their team: attendance, leave approval, appraisals |
| employee@demo.local | Employee | Own clock-in, leave, payslips, requests, courses, policies |

The names, numbers and documents in the demo are invented.
