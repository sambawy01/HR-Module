-- =============================================================================
-- 001_core.sql — HR module core schema.
--
-- One deployment serves one operator with many sites (branches, outlets,
-- properties, boats — a site is whatever place people clock in at). Nothing here
-- is specific to HMC; HMC-OS is one operator that will run it.
--
-- Ported from Pyra-ERP's HR plan (docs/hr-plan.md there) with the parts Pyra kept
-- in Odoo (directory, departments, jobs, leave, attendance) rebuilt as native
-- tables. Salary calculation is NOT here: USALI-12 owns it. This module sends
-- USALI-12 the employee master, pay versions and approved monthly inputs.
--
-- Money is integer minor units (piasters). Times are timestamptz; "day" columns
-- are the site's local calendar day (Africa/Cairo by default).
-- =============================================================================

-- ---------------------------------------------------------------- places
CREATE TABLE sites (
  id              BIGSERIAL PRIMARY KEY,
  code            TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  name_ar         TEXT NOT NULL DEFAULT '' CHECK (length(name_ar) <= 120),
  timezone        TEXT NOT NULL DEFAULT 'Africa/Cairo',
  latitude        DOUBLE PRECISION CHECK (latitude BETWEEN -90 AND 90),
  longitude       DOUBLE PRECISION CHECK (longitude BETWEEN -180 AND 180),
  geofence_m      INTEGER NOT NULL DEFAULT 150 CHECK (geofence_m BETWEEN 20 AND 5000),
  -- What happens to a phone punch outside the fence: kept but flagged for review, or refused.
  outside_fence   TEXT NOT NULL DEFAULT 'flag' CHECK (outside_fence IN ('flag', 'reject')),
  allow_phone     BOOLEAN NOT NULL DEFAULT TRUE,
  require_selfie  BOOLEAN NOT NULL DEFAULT TRUE,
  -- 'off': no face check. 'flag': a mismatch is kept but flagged. 'reject': a mismatch is refused.
  face_check      TEXT NOT NULL DEFAULT 'flag' CHECK (face_check IN ('off', 'flag', 'reject')),
  -- Weekly rest days, 0 = Sunday … 6 = Saturday (Friday by default). Leave days skip them.
  weekly_rest_days SMALLINT[] NOT NULL DEFAULT '{5}' CHECK (weekly_rest_days <@ '{0,1,2,3,4,5,6}'::smallint[]),
  -- The USALI-12 cost centre (property code) this site's payroll posts to.
  usali_cost_centre TEXT CHECK (usali_cost_centre IS NULL OR length(usali_cost_centre) BETWEEN 1 AND 40),
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((latitude IS NULL) = (longitude IS NULL))
);

-- ---------------------------------------------------------------- org
CREATE TABLE departments (
  id          BIGSERIAL PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  name_ar     TEXT NOT NULL DEFAULT '',
  parent_id   BIGINT REFERENCES departments(id) ON DELETE RESTRICT,
  -- USALI-12 accounts for this department's wages and employer cost (null = USALI-12's defaults).
  usali_expense_account        TEXT,
  usali_employer_cost_account  TEXT,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE TABLE jobs (
  id               BIGSERIAL PRIMARY KEY,
  code             TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  title            TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  title_ar         TEXT NOT NULL DEFAULT '',
  department_id    BIGINT REFERENCES departments(id) ON DELETE RESTRICT,
  budget_headcount INTEGER NOT NULL DEFAULT 0 CHECK (budget_headcount >= 0),
  active           BOOLEAN NOT NULL DEFAULT TRUE
);

-- ---------------------------------------------------------------- people
CREATE TABLE employees (
  id              BIGSERIAL PRIMARY KEY,
  code            TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  -- The user number on a ZKTeco face/fingerprint clock (ADMS PIN).
  device_pin      INTEGER UNIQUE CHECK (device_pin BETWEEN 1 AND 999999999),
  name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  name_ar         TEXT NOT NULL DEFAULT '',
  email           TEXT CHECK (email IS NULL OR email ~ '^[^@\s]+@[^@\s]+$'),
  phone           TEXT,
  national_id     TEXT CHECK (national_id IS NULL OR national_id ~ '^[0-9]{14}$' OR national_id ~ '^[A-Z0-9]{5,20}$'),
  birth_date      DATE,
  gender          TEXT CHECK (gender IS NULL OR gender IN ('male', 'female')),
  marital_status  TEXT CHECK (marital_status IS NULL OR marital_status IN ('single', 'married', 'divorced', 'widowed')),
  nationality     TEXT NOT NULL DEFAULT 'EG',
  address         TEXT NOT NULL DEFAULT '',
  emergency_contact_name  TEXT NOT NULL DEFAULT '',
  emergency_contact_phone TEXT NOT NULL DEFAULT '',
  military_status TEXT NOT NULL DEFAULT '',
  education       TEXT NOT NULL DEFAULT '',
  photo_file_id   BIGINT,
  hire_date       DATE NOT NULL,
  termination_date DATE CHECK (termination_date IS NULL OR termination_date >= hire_date),
  site_id         BIGINT NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  department_id   BIGINT REFERENCES departments(id) ON DELETE RESTRICT,
  job_id          BIGINT REFERENCES jobs(id) ON DELETE RESTRICT,
  manager_id      BIGINT REFERENCES employees(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'left')),
  -- Field staff may clock in from anywhere (no geofence).
  field_staff     BOOLEAN NOT NULL DEFAULT FALSE,
  -- Disability: drives the 45-day leave tier here and the tax status in USALI-12.
  disabled        BOOLEAN NOT NULL DEFAULT FALSE,
  payout_method   TEXT NOT NULL DEFAULT 'bank' CHECK (payout_method IN ('bank', 'wallet', 'cash')),
  bank_name       TEXT NOT NULL DEFAULT '',
  bank_account    TEXT NOT NULL DEFAULT '',
  wallet_number   TEXT NOT NULL DEFAULT '',
  si_enrolled     BOOLEAN NOT NULL DEFAULT TRUE,
  si_number       TEXT NOT NULL DEFAULT '',
  tax_exempt      BOOLEAN NOT NULL DEFAULT FALSE,
  usali_synced_hash TEXT,
  usali_synced_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (manager_id IS NULL OR manager_id <> id)
);
CREATE INDEX employees_site ON employees(site_id) WHERE status <> 'left';

-- Labour Law 14 of 2025 contract types. A pay or job change is a new dated version.
CREATE TABLE contracts (
  id               BIGSERIAL PRIMARY KEY,
  employee_id      BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('permanent', 'fixed_term', 'part_time', 'remote', 'flexible', 'job_sharing')),
  starts_on        DATE NOT NULL,
  ends_on          DATE CHECK (ends_on IS NULL OR ends_on >= starts_on),
  probation_ends_on DATE CHECK (probation_ends_on IS NULL OR probation_ends_on >= starts_on),
  notice_days      INTEGER NOT NULL DEFAULT 60 CHECK (notice_days BETWEEN 0 AND 365),
  weekly_hours     NUMERIC(5,2) NOT NULL DEFAULT 48 CHECK (weekly_hours > 0 AND weekly_hours <= 84),
  fixed_term_reason TEXT NOT NULL DEFAULT '',
  pay_type         TEXT NOT NULL DEFAULT 'monthly' CHECK (pay_type IN ('monthly', 'daily', 'hourly')),
  base_pay_minor   BIGINT NOT NULL CHECK (base_pay_minor >= 0),
  insured_wage_minor BIGINT CHECK (insured_wage_minor IS NULL OR insured_wage_minor >= 0),
  currency         TEXT NOT NULL DEFAULT 'EGP' CHECK (currency ~ '^[A-Z]{3}$'),
  job_id           BIGINT REFERENCES jobs(id) ON DELETE RESTRICT,
  note             TEXT NOT NULL DEFAULT '',
  created_by       BIGINT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, starts_on),
  CHECK (kind <> 'fixed_term' OR (ends_on IS NOT NULL AND length(trim(fixed_term_reason)) > 0))
);

CREATE TABLE contract_allowances (
  id           BIGSERIAL PRIMARY KEY,
  contract_id  BIGINT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  code         TEXT NOT NULL CHECK (code ~ '^[A-Z0-9_]{1,20}$'),
  name         TEXT NOT NULL,
  name_ar      TEXT NOT NULL DEFAULT '',
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  taxable      BOOLEAN NOT NULL DEFAULT TRUE,
  insurable    BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (contract_id, code)
);

-- ---------------------------------------------------------------- dated rules
-- Every legal figure is a dated row, never a constant in code (Pyra plan F1).
-- Pay figures (tax, social insurance) live in USALI-12's rule packs, not here.
CREATE TABLE hr_rules (
  effective_from           DATE PRIMARY KEY,
  probation_max_months     INTEGER NOT NULL DEFAULT 3  CHECK (probation_max_months BETWEEN 1 AND 12),
  max_hours_day            INTEGER NOT NULL DEFAULT 8  CHECK (max_hours_day BETWEEN 1 AND 24),
  max_hours_week           INTEGER NOT NULL DEFAULT 48 CHECK (max_hours_week BETWEEN 1 AND 168),
  annual_leave_yr1         INTEGER NOT NULL DEFAULT 15 CHECK (annual_leave_yr1 BETWEEN 0 AND 90),
  annual_leave_yr2         INTEGER NOT NULL DEFAULT 21 CHECK (annual_leave_yr2 BETWEEN 0 AND 90),
  annual_leave_senior      INTEGER NOT NULL DEFAULT 30 CHECK (annual_leave_senior BETWEEN 0 AND 90),
  annual_leave_senior_yrs  INTEGER NOT NULL DEFAULT 10 CHECK (annual_leave_senior_yrs BETWEEN 1 AND 50),
  annual_leave_senior_age  INTEGER NOT NULL DEFAULT 50 CHECK (annual_leave_senior_age BETWEEN 18 AND 80),
  annual_leave_disabled    INTEGER NOT NULL DEFAULT 45 CHECK (annual_leave_disabled BETWEEN 0 AND 90),
  carry_over_max_days      INTEGER NOT NULL DEFAULT 0  CHECK (carry_over_max_days BETWEEN 0 AND 90),
  grace_minutes            INTEGER NOT NULL DEFAULT 10 CHECK (grace_minutes BETWEEN 0 AND 120),
  overtime_min_minutes     INTEGER NOT NULL DEFAULT 30 CHECK (overtime_min_minutes BETWEEN 0 AND 240),
  night_starts             TIME    NOT NULL DEFAULT '19:00',
  night_ends               TIME    NOT NULL DEFAULT '07:00',
  penalty_cap_days         INTEGER NOT NULL DEFAULT 5  CHECK (penalty_cap_days BETWEEN 1 AND 30),
  absence_consec_warn_days INTEGER NOT NULL DEFAULT 10 CHECK (absence_consec_warn_days BETWEEN 1 AND 60),
  absence_year_warn_days   INTEGER NOT NULL DEFAULT 20 CHECK (absence_year_warn_days BETWEEN 1 AND 120),
  face_match_threshold     REAL    NOT NULL DEFAULT 0.5 CHECK (face_match_threshold > 0 AND face_match_threshold < 1.5),
  max_gps_accuracy_m       INTEGER NOT NULL DEFAULT 100 CHECK (max_gps_accuracy_m BETWEEN 5 AND 2000),
  biometric_retention_days INTEGER NOT NULL DEFAULT 90 CHECK (biometric_retention_days BETWEEN 1 AND 365),
  note                     TEXT NOT NULL DEFAULT '',
  updated_by               BIGINT,
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO hr_rules (effective_from, note) VALUES ('2025-09-01', 'Labour Law 14 of 2025 defaults. Confirm with counsel.');

CREATE TABLE public_holidays (
  day      DATE PRIMARY KEY,
  name     TEXT NOT NULL,
  name_ar  TEXT NOT NULL DEFAULT ''
);

-- ---------------------------------------------------------------- leave
CREATE TABLE leave_types (
  code           TEXT PRIMARY KEY CHECK (code ~ '^[a-z_]{2,20}$'),
  name           TEXT NOT NULL,
  name_ar        TEXT NOT NULL DEFAULT '',
  paid           BOOLEAN NOT NULL DEFAULT TRUE,
  -- Deducted from the annual balance (annual, casual).
  uses_annual    BOOLEAN NOT NULL DEFAULT FALSE,
  max_days_year  INTEGER CHECK (max_days_year IS NULL OR max_days_year > 0),
  active         BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO leave_types (code, name, name_ar, paid, uses_annual, max_days_year) VALUES
  ('annual',   'Annual leave',       'إجازة سنوية',        TRUE,  TRUE,  NULL),
  ('emergency','Emergency (casual) leave','إجازة عارضة',   TRUE,  TRUE,  7),
  ('sick',     'Sick leave',         'إجازة مرضية',        TRUE,  FALSE, NULL),
  ('unpaid',   'Unpaid leave',       'إجازة بدون أجر',     FALSE, FALSE, NULL),
  ('maternity','Maternity leave',    'إجازة وضع',          TRUE,  FALSE, NULL),
  ('pilgrimage','Pilgrimage leave',  'إجازة حج',           TRUE,  FALSE, NULL),
  ('exam',     'Exam leave',         'إجازة امتحانات',     TRUE,  FALSE, NULL),
  ('bereavement','Bereavement leave','إجازة وفاة',         TRUE,  FALSE, 3);

-- The balance is the sum of the ledger; nothing stores a running total.
CREATE TABLE leave_ledger (
  id          BIGSERIAL PRIMARY KEY,
  employee_id BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  days        NUMERIC(6,2) NOT NULL CHECK (days <> 0),
  kind        TEXT NOT NULL CHECK (kind IN ('accrual', 'taken', 'adjustment', 'carry_over', 'expiry')),
  -- One accrual per employee per month: accrual_key = 'YYYY-MM'.
  accrual_key TEXT,
  request_id  BIGINT,
  note        TEXT NOT NULL DEFAULT '',
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, accrual_key)
);

CREATE TABLE leave_requests (
  id           BIGSERIAL PRIMARY KEY,
  employee_id  BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_code   TEXT NOT NULL REFERENCES leave_types(code),
  starts_on    DATE NOT NULL,
  ends_on      DATE NOT NULL CHECK (ends_on >= starts_on),
  days         NUMERIC(6,2) NOT NULL CHECK (days > 0),
  reason       TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by   BIGINT,
  decided_at   TIMESTAMPTZ,
  decision_note TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX leave_requests_open ON leave_requests(status, starts_on);
ALTER TABLE leave_ledger ADD CONSTRAINT leave_ledger_request FOREIGN KEY (request_id) REFERENCES leave_requests(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------- shifts
CREATE TABLE shift_templates (
  id            BIGSERIAL PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,9}$'),
  name          TEXT NOT NULL,
  starts_at     TIME NOT NULL,
  ends_at       TIME NOT NULL,
  break_minutes INTEGER NOT NULL DEFAULT 60 CHECK (break_minutes BETWEEN 0 AND 240),
  active        BOOLEAN NOT NULL DEFAULT TRUE
);

-- A day with no shift row is a rest day.
CREATE TABLE shifts (
  id            BIGSERIAL PRIMARY KEY,
  employee_id   BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  day           DATE NOT NULL,
  site_id       BIGINT NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  starts_at     TIMESTAMPTZ NOT NULL,
  ends_at       TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
  break_minutes INTEGER NOT NULL DEFAULT 60 CHECK (break_minutes BETWEEN 0 AND 240),
  template_id   BIGINT REFERENCES shift_templates(id) ON DELETE SET NULL,
  published     BOOLEAN NOT NULL DEFAULT FALSE,
  note          TEXT NOT NULL DEFAULT '',
  UNIQUE (employee_id, day)
);

-- ---------------------------------------------------------------- consent & biometrics
-- PDPL (Law 151 of 2020): location, selfie and face data only with written consent.
CREATE TABLE consents (
  id           BIGSERIAL PRIMARY KEY,
  employee_id  BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('location', 'selfie', 'face')),
  text_version TEXT NOT NULL,
  recorded_by  BIGINT,
  recorded_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  withdrawn_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX consents_live ON consents(employee_id, kind) WHERE withdrawn_at IS NULL;

-- A 128-number face descriptor (not a photo). Removed when face consent is withdrawn.
CREATE TABLE face_profiles (
  employee_id  BIGINT PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
  descriptor   REAL[] NOT NULL CHECK (array_length(descriptor, 1) = 128),
  samples      INTEGER NOT NULL DEFAULT 1 CHECK (samples BETWEEN 1 AND 10),
  enrolled_by  BIGINT,
  enrolled_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- clocks & punches
CREATE TABLE devices (
  id           BIGSERIAL PRIMARY KEY,
  serial       TEXT NOT NULL UNIQUE CHECK (serial ~ '^[A-Za-z0-9_-]{4,40}$'),
  site_id      BIGINT NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  name         TEXT NOT NULL DEFAULT '',
  kind         TEXT NOT NULL DEFAULT 'zkteco_adms' CHECK (kind IN ('zkteco_adms')),
  last_seen_at TIMESTAMPTZ,
  last_ip      TEXT,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One stream for every clock: face device, phone, kiosk, web, manual correction.
CREATE TABLE punches (
  id            BIGSERIAL PRIMARY KEY,
  employee_id   BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  at            TIMESTAMPTZ NOT NULL,
  direction     TEXT NOT NULL DEFAULT 'auto' CHECK (direction IN ('in', 'out', 'auto')),
  source        TEXT NOT NULL CHECK (source IN ('device', 'phone', 'kiosk', 'web', 'manual')),
  site_id       BIGINT REFERENCES sites(id) ON DELETE SET NULL,
  device_id     BIGINT REFERENCES devices(id) ON DELETE SET NULL,
  device_verify INTEGER,
  latitude      DOUBLE PRECISION,
  longitude     DOUBLE PRECISION,
  accuracy_m    REAL,
  distance_m    REAL,
  selfie_file_id BIGINT,
  face_distance REAL,
  verdict       TEXT NOT NULL DEFAULT 'accepted' CHECK (verdict IN ('accepted', 'flagged', 'rejected')),
  flags         TEXT[] NOT NULL DEFAULT '{}',
  reviewed_by   BIGINT,
  reviewed_at   TIMESTAMPTZ,
  note          TEXT NOT NULL DEFAULT '',
  created_by    BIGINT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  biometrics_purged_at TIMESTAMPTZ,
  UNIQUE (employee_id, at, source)
);
CREATE INDEX punches_day ON punches(employee_id, at);
CREATE INDEX punches_flagged ON punches(verdict) WHERE verdict = 'flagged' AND reviewed_at IS NULL;

-- One computed row per person per day. Recomputed from punches, shifts, leave, holidays.
CREATE TABLE attendance_days (
  employee_id         BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  day                 DATE NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('present', 'absent', 'leave', 'holiday', 'rest', 'incomplete', 'upcoming')),
  shift_id            BIGINT REFERENCES shifts(id) ON DELETE SET NULL,
  first_in            TIMESTAMPTZ,
  last_out            TIMESTAMPTZ,
  scheduled_minutes   INTEGER NOT NULL DEFAULT 0,
  worked_minutes      INTEGER NOT NULL DEFAULT 0,
  late_minutes        INTEGER NOT NULL DEFAULT 0,
  early_leave_minutes INTEGER NOT NULL DEFAULT 0,
  overtime_day_minutes   INTEGER NOT NULL DEFAULT 0,
  overtime_night_minutes INTEGER NOT NULL DEFAULT 0,
  rest_day_minutes    INTEGER NOT NULL DEFAULT 0,
  holiday_minutes     INTEGER NOT NULL DEFAULT 0,
  leave_code          TEXT REFERENCES leave_types(code),
  -- A reviewer may waive lateness/absence with a written reason.
  waived              BOOLEAN NOT NULL DEFAULT FALSE,
  waive_reason        TEXT NOT NULL DEFAULT '',
  reviewed_by         BIGINT,
  computed_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, day),
  CHECK (NOT waived OR length(trim(waive_reason)) >= 4)
);

-- ---------------------------------------------------------------- payroll hand-off
CREATE TABLE payroll_periods (
  period       TEXT PRIMARY KEY CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'sent')),
  built_at     TIMESTAMPTZ,
  approved_by  BIGINT,
  approved_at  TIMESTAMPTZ,
  sent_at      TIMESTAMPTZ,
  note         TEXT NOT NULL DEFAULT ''
);

-- What goes to USALI-12's POST /properties/:code/payroll/inputs, one row per kind.
CREATE TABLE payroll_inputs (
  id           BIGSERIAL PRIMARY KEY,
  period       TEXT NOT NULL REFERENCES payroll_periods(period) ON DELETE CASCADE,
  employee_id  BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('worked_days', 'worked_hours', 'overtime_day', 'overtime_night',
                 'rest_day_hours', 'holiday_hours', 'absence_days', 'lateness_minutes',
                 'bonus', 'one_off_allowance', 'penalty', 'deduction')),
  quantity     TEXT CHECK (quantity IS NULL OR quantity ~ '^[0-9]+(\.[0-9]{1,3})?$'),
  amount_minor BIGINT CHECK (amount_minor IS NULL OR amount_minor >= 0),
  description  TEXT NOT NULL DEFAULT '',
  -- 'attendance' rows are rebuilt from attendance; 'manual' rows are typed by HR and kept.
  origin       TEXT NOT NULL DEFAULT 'attendance' CHECK (origin IN ('attendance', 'manual')),
  source_ref   TEXT NOT NULL UNIQUE,
  sent_at      TIMESTAMPTZ,
  send_error   TEXT,
  CHECK ((quantity IS NULL) <> (amount_minor IS NULL))
);

-- ---------------------------------------------------------------- users & audit
CREATE TABLE users (
  id              BIGSERIAL PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE CHECK (email = lower(email) AND email ~ '^[^@\s]+@[^@\s]+$'),
  name            TEXT NOT NULL,
  password_hash   TEXT NOT NULL,
  -- admin: everything. executive: every dashboard, read-only on people. hr: all HR work.
  -- manager: their own team (everyone under them). finance: payroll. employee: self-service.
  role            TEXT NOT NULL CHECK (role IN ('admin', 'executive', 'hr', 'manager', 'finance', 'employee')),
  employee_id     BIGINT UNIQUE REFERENCES employees(id) ON DELETE SET NULL,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  session_version INTEGER NOT NULL DEFAULT 1,
  failed_logins   INTEGER NOT NULL DEFAULT 0,
  locked_until    TIMESTAMPTZ,
  last_login_at   TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (role <> 'employee' OR employee_id IS NOT NULL)
);

CREATE TABLE audit_log (
  id         BIGSERIAL PRIMARY KEY,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id   BIGINT,
  action     TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  TEXT,
  detail     JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_entity ON audit_log(entity, entity_id);
