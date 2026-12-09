-- =============================================================================
-- 002_modules.sql — files, payroll & payslips, HR requests, performance & KPIs,
-- surveys, learning, policies, employee documents.
-- =============================================================================

-- ---------------------------------------------------------------- files
-- Files live in the database: one backup covers everything, and the same build
-- runs on the client's own server and in the cloud. Ten MB a file is plenty for
-- scanned documents at a 50-person company.
CREATE TABLE files (
  id          BIGSERIAL PRIMARY KEY,
  filename    TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  mime        TEXT NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')),
  size_bytes  INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256      TEXT NOT NULL,
  content     BYTEA NOT NULL,
  -- Who may read it: 'employee' files are visible to that employee and HR; 'public' to everyone signed in.
  visibility  TEXT NOT NULL DEFAULT 'employee' CHECK (visibility IN ('employee', 'hr', 'public')),
  employee_id BIGINT REFERENCES employees(id) ON DELETE CASCADE,
  uploaded_by BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE employees ADD CONSTRAINT employees_photo FOREIGN KEY (photo_file_id) REFERENCES files(id) ON DELETE SET NULL;
ALTER TABLE punches ADD CONSTRAINT punches_selfie FOREIGN KEY (selfie_file_id) REFERENCES files(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------- documents
CREATE TABLE document_types (
  code       TEXT PRIMARY KEY CHECK (code ~ '^[a-z_]{2,30}$'),
  name       TEXT NOT NULL,
  name_ar    TEXT NOT NULL DEFAULT '',
  required   BOOLEAN NOT NULL DEFAULT FALSE,
  has_expiry BOOLEAN NOT NULL DEFAULT FALSE,
  sort       INTEGER NOT NULL DEFAULT 100
);
INSERT INTO document_types (code, name, name_ar, required, has_expiry, sort) VALUES
  ('national_id',     'National ID (both sides)',    'صورة البطاقة الشخصية',  TRUE,  TRUE,  10),
  ('birth_certificate','Birth certificate',          'شهادة الميلاد',          TRUE,  FALSE, 20),
  ('qualification',   'Educational qualification',   'المؤهل الدراسي',         TRUE,  FALSE, 30),
  ('military_status', 'Military service status',     'موقف التجنيد',           TRUE,  FALSE, 40),
  ('criminal_record', 'Criminal record certificate', 'فيش وتشبيه',             TRUE,  TRUE,  50),
  ('photo',           'Personal photos',             'صور شخصية',              TRUE,  FALSE, 60),
  ('insurance_print', 'Social insurance print-out',  'برنت التأمينات',         TRUE,  FALSE, 70),
  ('work_permit',     'Work permit (non-Egyptians)', 'تصريح العمل',            FALSE, TRUE,  80),
  ('medical',         'Medical certificate',         'شهادة طبية',             FALSE, TRUE,  90),
  ('signed_contract', 'Signed contract',             'العقد الموقع',           FALSE, FALSE, 100),
  ('other',           'Other',                       'أخرى',                   FALSE, FALSE, 200);

CREATE TABLE employee_documents (
  id           BIGSERIAL PRIMARY KEY,
  employee_id  BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  doc_type     TEXT NOT NULL REFERENCES document_types(code),
  file_id      BIGINT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  expires_on   DATE,
  note         TEXT NOT NULL DEFAULT '',
  verified_by  BIGINT,
  verified_at  TIMESTAMPTZ,
  uploaded_by  BIGINT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX employee_documents_emp ON employee_documents(employee_id);

-- ---------------------------------------------------------------- payroll
-- Effective-dated statutory rules, the same shape and the same EG pack as USALI-12
-- (migrations 360/361 there), so a payslip here and a run there agree to the piaster.
CREATE TABLE payroll_rule_sets (
  id                 BIGSERIAL PRIMARY KEY,
  jurisdiction       TEXT NOT NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('social_insurance', 'income_tax', 'overtime', 'working_time', 'deduction_limits', 'contribution')),
  component          TEXT NOT NULL DEFAULT '',
  effective_from     DATE NOT NULL,
  revision           INTEGER NOT NULL DEFAULT 1,
  params             JSONB NOT NULL,
  source             TEXT NOT NULL DEFAULT '',
  confidence         TEXT NOT NULL DEFAULT 'low' CHECK (confidence IN ('high', 'medium', 'low')),
  needs_confirmation BOOLEAN NOT NULL DEFAULT TRUE,
  notes              TEXT NOT NULL DEFAULT '',
  UNIQUE (jurisdiction, kind, component, effective_from, revision)
);

INSERT INTO payroll_rule_sets
  (jurisdiction, kind, component, effective_from, revision, params, source, confidence, needs_confirmation, notes)
VALUES
  -- -------------------------------------------------------------- social insurance
  -- Social Insurance and Pensions Law 148/2019: employee 11%, employer 18.75% of the
  -- insurable wage, bounded by an annual minimum and maximum that rise each January.
  ('EG', 'social_insurance', '', DATE '2024-01-01', 1,
   '{"employeeRatePpm":110000,"employerRatePpm":187500,"minInsurableMinor":"200000","maxInsurableMinor":"1260000","employeeShareTaxDeductible":true}',
   'Law 148/2019 (rates); NOSI annual limits for 2024 as reported in the press (EGP 2,000 / 12,600 per month)',
   'medium', TRUE,
   'Rates: high confidence. 2024 min/max from memory of NOSI announcements — confirm.'),
  ('EG', 'social_insurance', '', DATE '2025-01-01', 1,
   '{"employeeRatePpm":110000,"employerRatePpm":187500,"minInsurableMinor":"230000","maxInsurableMinor":"1450000","employeeShareTaxDeductible":true}',
   'Law 148/2019; NOSI limits for 2025 (EGP 2,300 / 14,500) — Zawya / Arab Finance reporting of the 2026 increase quotes these as the prior limits',
   'medium', TRUE, ''),
  ('EG', 'social_insurance', '', DATE '2026-01-01', 1,
   '{"employeeRatePpm":110000,"employerRatePpm":187500,"minInsurableMinor":"270000","maxInsurableMinor":"1670000","employeeShareTaxDeductible":true}',
   'Law 148/2019; NOSI limits effective 1 Jan 2026 (EGP 2,700 / 16,700) — Zawya, Arab Finance, Mercans statutory alert',
   'medium', TRUE,
   'Whether contributions are pro-rated for a partial first/last month is not modelled (full month) — confirm.'),

  -- -------------------------------------------------------------- income tax
  -- Income Tax Law 91/2005 as amended. Annual brackets on taxable salary income
  -- after the personal exemption; "bracket exclusion": above EGP 600,000 of annual
  -- taxable income the lower brackets are progressively withdrawn.
  -- Coverage deliberately starts 2024-01-01: earlier periods are refused rather
  -- than computed with rules nobody checked.
  ('EG', 'income_tax', '', DATE '2024-01-01', 1,
   '{"method":"annualised","periodsPerYear":12,
     "personalExemptionAnnualMinor":"1500000",
     "exemptionByStatus":{"disabled":"2250000"},
     "taxBaseRoundingMinor":"1000",
     "brackets":[
       {"upToMinor":"3000000","ratePpm":0},
       {"upToMinor":"4500000","ratePpm":100000},
       {"upToMinor":"6000000","ratePpm":150000},
       {"upToMinor":"20000000","ratePpm":200000},
       {"upToMinor":"40000000","ratePpm":225000},
       {"upToMinor":"120000000","ratePpm":250000},
       {"upToMinor":null,"ratePpm":275000}],
     "bracketExclusions":[
       {"incomeAboveMinor":"60000000","startBracketIndex":1},
       {"incomeAboveMinor":"70000000","startBracketIndex":2},
       {"incomeAboveMinor":"80000000","startBracketIndex":3},
       {"incomeAboveMinor":"90000000","startBracketIndex":4},
       {"incomeAboveMinor":"120000000","startBracketIndex":5}]}',
   'Law 91/2005 as amended by Law 30/2023 (brackets incl. 27.5% above EGP 1.2m; personal exemption EGP 15,000; disabled EGP 22,500) — secondary sources',
   'low', TRUE,
   'Bracket edges and the exclusion bands are from memory of the 2023 amendment; the base rounding (down to EGP 10) is a recalled practice. Confirm every figure.'),
  ('EG', 'income_tax', '', DATE '2024-03-01', 1,
   '{"method":"annualised","periodsPerYear":12,
     "personalExemptionAnnualMinor":"2000000",
     "exemptionByStatus":{"disabled":"3000000"},
     "taxBaseRoundingMinor":"1000",
     "brackets":[
       {"upToMinor":"4000000","ratePpm":0},
       {"upToMinor":"5500000","ratePpm":100000},
       {"upToMinor":"7000000","ratePpm":150000},
       {"upToMinor":"20000000","ratePpm":200000},
       {"upToMinor":"40000000","ratePpm":225000},
       {"upToMinor":"120000000","ratePpm":250000},
       {"upToMinor":null,"ratePpm":275000}],
     "bracketExclusions":[
       {"incomeAboveMinor":"60000000","startBracketIndex":1},
       {"incomeAboveMinor":"70000000","startBracketIndex":2},
       {"incomeAboveMinor":"80000000","startBracketIndex":3},
       {"incomeAboveMinor":"90000000","startBracketIndex":4},
       {"incomeAboveMinor":"120000000","startBracketIndex":5}]}',
   'Law 91/2005 as amended by Law 7/2024, in force 1 March 2024 (zero band EGP 40,000; 10% to 55,000; 15% to 70,000; personal exemption EGP 20,000; disabled EGP 30,000) — Mercans, PaySpace, Andersen summaries',
   'medium', TRUE,
   'Brackets and exemption: medium. Exclusion bands (600k/700k/800k/900k/1.2m, applied to annual taxable income AFTER the exemption) and the EGP 10 base rounding: low — confirm. The annualised monthly method is a simplification of the year-end settlement practice.'),

  -- -------------------------------------------------------------- overtime
  -- Multipliers of the HOURLY rate paid for the hour. rest_day / holiday are the
  -- ADDITIONAL pay for hours worked on those days (the day itself is already in a
  -- monthly salary).
  ('EG', 'overtime', '', DATE '2020-01-01', 1,
   '{"dayPpm":1350000,"nightPpm":1700000,"restDayPpm":1000000,"holidayPpm":2000000}',
   'Labour Law 12/2003 art. 85 (day +35%, night +70%, rest day: an additional day''s wage) and art. 52 (official holiday: double wage)',
   'medium', TRUE,
   'Day/night: high. Rest-day and holiday treatment (additional 1x and 2x of the hourly rate per hour worked) is an interpretation — confirm.'),
  ('EG', 'overtime', '', DATE '2025-09-01', 1,
   '{"dayPpm":1350000,"nightPpm":1700000,"restDayPpm":1000000,"holidayPpm":2000000}',
   'Labour Law 14/2025 (in force 1 September 2025; replaces Law 12/2003): not less than +35% day / +70% night; rest day: an additional day''s wage plus a substitute rest day',
   'medium', TRUE,
   'Same figures, new legal basis. Holiday work under Law 14/2025 not verified — confirm.'),

  -- -------------------------------------------------------------- working time
  ('EG', 'working_time', '', DATE '2020-01-01', 1,
   '{"hoursPerDay":8,"hoursPerWeek":48,"monthDaysDivisor":30}',
   'Labour Law 12/2003 (8 h/day, 48 h/week); Law 14/2025 keeps 48 h/week; the /30 day rate is Egyptian practice for monthly salaries',
   'medium', TRUE,
   'The monthly-to-daily divisor (30) and hours per day (8) define every overtime, absence and lateness amount — confirm.'),

  -- -------------------------------------------------------------- deduction limits
  ('EG', 'deduction_limits', '', DATE '2020-01-01', 1,
   '{"loanInstalmentMaxPpmOfGross":100000,"penaltyMaxDaysPerMonth":5}',
   'Labour Law 12/2003 (loan recovery at most 10% of the wage; penalties at most 5 days'' wage per month) — recalled, and Law 14/2025 not checked',
   'low', TRUE, 'Confirm both limits under Law 14/2025.'),

  -- -------------------------------------------------------------- optional contributions
  ('EG', 'contribution', 'martyrs_fund', DATE '2021-01-01', 1,
   '{"nameEn":"Martyrs'' Families Fund","nameAr":"صندوق تكريم الشهداء","base":"gross","employeeRatePpm":500,"employerRatePpm":0,"taxDeductible":false,"enabledByDefault":true}',
   'Law 16/2018 as amended by Law 4/2021: 0.05% of the gross monthly wage, deducted from the employee (public and private sector; temporary and casual workers exempt) — Eurofast, Mondaq, ZenHR',
   'medium', TRUE,
   'Effective date (set to 2021-01-01), the base (gross vs basic), the casual-worker exemption and whether it is deductible for income tax — confirm.'),
  ('EG', 'contribution', 'universal_health_insurance', DATE '2019-07-01', 1,
   '{"nameEn":"Universal Health Insurance","nameAr":"التأمين الصحي الشامل","base":"insured_wage","employeeRatePpm":10000,"employerRatePpm":30000,"taxDeductible":true,"enabledByDefault":false}',
   'Law 2/2018 (Universal Health Insurance): employee 1%, employer 3% of the wage, only in governorates where the system has been rolled out',
   'low', TRUE,
   'DISABLED by default. Rates, base, the interaction with the 18.75% SI employer share, and the roll-out governorates — confirm before enabling for any tenant.')
ON CONFLICT (jurisdiction, kind, component, effective_from, revision) DO NOTHING;

-- The monthly run. calculated → approved (by a different person) → paid.
ALTER TABLE payroll_periods DROP CONSTRAINT payroll_periods_status_check;
ALTER TABLE payroll_periods ADD CONSTRAINT payroll_periods_status_check
  CHECK (status IN ('open', 'calculated', 'approved', 'paid'));
ALTER TABLE payroll_periods ADD COLUMN calculated_by BIGINT;
ALTER TABLE payroll_periods ADD COLUMN calculated_at TIMESTAMPTZ;
ALTER TABLE payroll_periods ADD COLUMN paid_at TIMESTAMPTZ;
ALTER TABLE payroll_periods ADD COLUMN usali_sent_at TIMESTAMPTZ;
ALTER TABLE payroll_periods ADD CONSTRAINT payroll_separation_of_duties
  CHECK (approved_by IS NULL OR calculated_by IS NULL OR approved_by <> calculated_by);

CREATE TABLE loans (
  id                 BIGSERIAL PRIMARY KEY,
  employee_id        BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind               TEXT NOT NULL DEFAULT 'advance' CHECK (kind IN ('advance', 'loan')),
  principal_minor    BIGINT NOT NULL CHECK (principal_minor > 0),
  instalment_minor   BIGINT NOT NULL CHECK (instalment_minor > 0),
  remaining_minor    BIGINT NOT NULL CHECK (remaining_minor >= 0),
  first_period       TEXT NOT NULL CHECK (first_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  note               TEXT NOT NULL DEFAULT '',
  created_by         BIGINT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE payslips (
  id                 BIGSERIAL PRIMARY KEY,
  period             TEXT NOT NULL REFERENCES payroll_periods(period) ON DELETE CASCADE,
  employee_id        BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  pay_type           TEXT NOT NULL,
  currency           TEXT NOT NULL DEFAULT 'EGP',
  gross_minor        BIGINT NOT NULL,
  deductions_minor   BIGINT NOT NULL,
  net_minor          BIGINT NOT NULL,
  employer_cost_minor BIGINT NOT NULL,
  items              JSONB NOT NULL,
  totals             JSONB NOT NULL,
  warnings           JSONB NOT NULL DEFAULT '[]',
  rule_snapshot      JSONB NOT NULL,
  published          BOOLEAN NOT NULL DEFAULT FALSE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (period, employee_id),
  CHECK (net_minor = gross_minor - deductions_minor)
);

-- ---------------------------------------------------------------- HR requests
CREATE TABLE hr_requests (
  id            BIGSERIAL PRIMARY KEY,
  employee_id   BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('salary_certificate', 'employment_letter', 'experience_letter',
                  'salary_advance', 'data_update', 'equipment', 'complaint', 'other')),
  subject       TEXT NOT NULL CHECK (length(subject) BETWEEN 3 AND 200),
  details       TEXT NOT NULL DEFAULT '' CHECK (length(details) <= 4000),
  amount_minor  BIGINT CHECK (amount_minor IS NULL OR amount_minor > 0),
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'rejected', 'cancelled')),
  assigned_to   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  response      TEXT NOT NULL DEFAULT '',
  response_file_id BIGINT REFERENCES files(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at     TIMESTAMPTZ
);
CREATE INDEX hr_requests_open ON hr_requests(status) WHERE status IN ('open', 'in_progress');

-- ---------------------------------------------------------------- performance
CREATE TABLE appraisal_cycles (
  id             BIGSERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  name_ar        TEXT NOT NULL DEFAULT '',
  kind           TEXT NOT NULL CHECK (kind IN ('mid_year', 'annual', 'probation')),
  period_start   DATE NOT NULL,
  period_end     DATE NOT NULL CHECK (period_end >= period_start),
  self_due       DATE NOT NULL,
  manager_due    DATE NOT NULL CHECK (manager_due >= self_due),
  -- Score = objectives × objectives_weight% + competencies × (100 − objectives_weight)%.
  objectives_weight INTEGER NOT NULL DEFAULT 60 CHECK (objectives_weight BETWEEN 0 AND 100),
  competencies   JSONB NOT NULL DEFAULT '[]',
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed')),
  created_by     BIGINT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE appraisals (
  id               BIGSERIAL PRIMARY KEY,
  cycle_id         BIGINT NOT NULL REFERENCES appraisal_cycles(id) ON DELETE CASCADE,
  employee_id      BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  reviewer_id      BIGINT REFERENCES employees(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'self_review' CHECK (status IN ('self_review', 'manager_review', 'completed')),
  self_ratings     JSONB NOT NULL DEFAULT '{}',
  self_comment     TEXT NOT NULL DEFAULT '',
  self_submitted_at TIMESTAMPTZ,
  manager_ratings  JSONB NOT NULL DEFAULT '{}',
  manager_comment  TEXT NOT NULL DEFAULT '',
  objectives_score NUMERIC(5,2),
  competency_score NUMERIC(5,2),
  overall_score    NUMERIC(5,2),
  overall_rating   TEXT CHECK (overall_rating IS NULL OR overall_rating IN ('outstanding', 'exceeds', 'meets', 'below', 'unsatisfactory')),
  completed_at     TIMESTAMPTZ,
  UNIQUE (cycle_id, employee_id)
);

-- Objectives and KPIs: a measurable target, its current value and its weight.
CREATE TABLE objectives (
  id           BIGSERIAL PRIMARY KEY,
  employee_id  BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  cycle_id     BIGINT REFERENCES appraisal_cycles(id) ON DELETE SET NULL,
  title        TEXT NOT NULL CHECK (length(title) BETWEEN 3 AND 200),
  description  TEXT NOT NULL DEFAULT '',
  unit         TEXT NOT NULL DEFAULT '%',
  -- 'higher': more is better (sales). 'lower': less is better (complaints, days late).
  direction    TEXT NOT NULL DEFAULT 'higher' CHECK (direction IN ('higher', 'lower')),
  baseline     NUMERIC(14,2) NOT NULL DEFAULT 0,
  target       NUMERIC(14,2) NOT NULL,
  current      NUMERIC(14,2) NOT NULL DEFAULT 0,
  weight       INTEGER NOT NULL DEFAULT 20 CHECK (weight BETWEEN 1 AND 100),
  due_on       DATE,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'achieved', 'missed', 'cancelled')),
  created_by   BIGINT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (target <> baseline)
);

CREATE TABLE objective_updates (
  id           BIGSERIAL PRIMARY KEY,
  objective_id BIGINT NOT NULL REFERENCES objectives(id) ON DELETE CASCADE,
  value        NUMERIC(14,2) NOT NULL,
  note         TEXT NOT NULL DEFAULT '',
  by_user      BIGINT,
  at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- surveys
CREATE TABLE surveys (
  id           BIGSERIAL PRIMARY KEY,
  title        TEXT NOT NULL,
  title_ar     TEXT NOT NULL DEFAULT '',
  description  TEXT NOT NULL DEFAULT '',
  kind         TEXT NOT NULL DEFAULT 'engagement' CHECK (kind IN ('engagement', 'satisfaction', 'pulse', 'exit', 'other')),
  anonymous    BOOLEAN NOT NULL DEFAULT TRUE,
  -- [{id, type: scale|enps|choice|text, text, text_ar, options?}]
  questions    JSONB NOT NULL CHECK (jsonb_typeof(questions) = 'array'),
  opens_on     DATE NOT NULL,
  closes_on    DATE NOT NULL CHECK (closes_on >= opens_on),
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed')),
  created_by   BIGINT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Anonymous answers carry no employee id; the participation row (separate) stops a second answer.
CREATE TABLE survey_participation (
  survey_id    BIGINT NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  employee_id  BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  submitted_on DATE NOT NULL,
  PRIMARY KEY (survey_id, employee_id)
);
CREATE TABLE survey_responses (
  id           BIGSERIAL PRIMARY KEY,
  survey_id    BIGINT NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  employee_id  BIGINT REFERENCES employees(id) ON DELETE SET NULL,
  department_id BIGINT,
  answers      JSONB NOT NULL
);

-- ---------------------------------------------------------------- learning
CREATE TABLE courses (
  id              BIGSERIAL PRIMARY KEY,
  code            TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  title           TEXT NOT NULL,
  title_ar        TEXT NOT NULL DEFAULT '',
  description     TEXT NOT NULL DEFAULT '',
  category        TEXT NOT NULL DEFAULT 'general',
  provider        TEXT NOT NULL DEFAULT '',
  duration_minutes INTEGER NOT NULL DEFAULT 60 CHECK (duration_minutes > 0),
  mandatory       BOOLEAN NOT NULL DEFAULT FALSE,
  -- Free courses enrol at once; others wait for HR's approval.
  needs_approval  BOOLEAN NOT NULL DEFAULT FALSE,
  capacity        INTEGER CHECK (capacity IS NULL OR capacity > 0),
  starts_on       DATE,
  ends_on         DATE,
  published       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE course_lessons (
  id         BIGSERIAL PRIMARY KEY,
  course_id  BIGINT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  title      TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('video', 'link', 'text', 'file')),
  url        TEXT CHECK (url IS NULL OR url ~ '^https://'),
  body       TEXT NOT NULL DEFAULT '',
  file_id    BIGINT REFERENCES files(id) ON DELETE SET NULL,
  minutes    INTEGER NOT NULL DEFAULT 10,
  UNIQUE (course_id, seq)
);

CREATE TABLE enrollments (
  course_id     BIGINT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  employee_id   BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  status        TEXT NOT NULL DEFAULT 'registered' CHECK (status IN ('requested', 'registered', 'in_progress', 'completed', 'withdrawn', 'rejected')),
  lessons_done  BIGINT[] NOT NULL DEFAULT '{}',
  registered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at  TIMESTAMPTZ,
  PRIMARY KEY (course_id, employee_id)
);

-- ---------------------------------------------------------------- policies
CREATE TABLE policies (
  id            BIGSERIAL PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  title         TEXT NOT NULL,
  title_ar      TEXT NOT NULL DEFAULT '',
  category      TEXT NOT NULL DEFAULT 'policy' CHECK (category IN ('policy', 'procedure', 'regulation', 'handbook', 'form')),
  version       INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  summary       TEXT NOT NULL DEFAULT '',
  body          TEXT NOT NULL DEFAULT '',
  file_id       BIGINT REFERENCES files(id) ON DELETE SET NULL,
  effective_on  DATE NOT NULL DEFAULT CURRENT_DATE,
  requires_ack  BOOLEAN NOT NULL DEFAULT TRUE,
  published     BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- "I have read and understood": one row per person per policy version.
CREATE TABLE policy_acks (
  policy_id    BIGINT NOT NULL REFERENCES policies(id) ON DELETE CASCADE,
  version      INTEGER NOT NULL,
  employee_id  BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  acked_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (policy_id, version, employee_id)
);
