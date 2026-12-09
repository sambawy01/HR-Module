// Lists translation keys that screens use but the dictionaries lack, in both forms:
//   t("x.y")             — fixed keys
//   t(`x.${value}`)      — key families: every value the database or code can produce
// Exit code 1 when anything is missing, so it can run in CI.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const dicts = ["src/lib/i18n/common.ts", "src/lib/i18n/modules.ts"].map((f) => readFileSync(f, "utf8")).join("\n");
const have = new Set([...dicts.matchAll(/"([a-z0-9_.]+)":\s*\[/g)].map((m) => m[1]));

const used = new Set();
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.tsx?$/.test(f)) for (const m of readFileSync(p, "utf8").matchAll(/\bt\("([a-z0-9_.]+)"/g)) used.add(m[1]);
  }
};
walk("src");

// Values each dynamic family can take (from the CHECK constraints and code).
const families = {
  "status.": ["present", "absent", "leave", "holiday", "rest", "incomplete", "upcoming", "pending", "approved", "rejected", "cancelled"],
  "dir.": ["in", "out", "auto"],
  "source.": ["device", "phone", "kiosk", "web", "manual"],
  "verdict.": ["accepted", "flagged", "rejected"],
  "consent.": ["location", "selfie", "face"],
  "flag.": ["outside_geofence", "poor_accuracy", "no_location", "no_selfie", "face_mismatch", "face_not_enrolled", "no_face_detected", "phone_not_allowed", "no_location_consent", "failed", "too_soon"],
  "role.": ["admin", "executive", "hr", "manager", "finance", "employee"],
  "common.": ["open", "closed", "draft"],
  "day.": ["0", "1", "2", "3", "4", "5", "6"],
  "req.": ["open", "in_progress", "done", "rejected", "cancelled", "pending", "approved"],
  "req.filter.": ["active", "done", "rejected", "all"],
  "req.kind.": ["salary_certificate", "employment_letter", "experience_letter", "salary_advance", "data_update", "equipment", "complaint", "other"],
  "leave.err.": ["dates", "type", "overlap", "denied", "invalid", "no_working_days", "over_yearly_limit", "insufficient_balance"],
  "pay.status.": ["open", "calculated", "approved", "paid"],
  "pay.kind.": ["worked_days", "worked_hours", "overtime_day", "overtime_night", "rest_day_hours", "holiday_hours", "absence_days", "lateness_minutes", "bonus", "one_off_allowance", "penalty", "deduction"],
  "pay.loan.": ["advance", "loan"],
  "pay.err.": ["input", "period_locked", "not_calculated", "same_person", "stale_calculation", "not_approved", "usali_not_configured"],
  "perf.kind.": ["mid_year", "annual", "probation"],
  "perf.app.": ["self_review", "manager_review", "completed"],
  "perf.rating.": ["outstanding", "exceeds", "meets", "below", "unsatisfactory"],
  "perf.status.": ["active", "achieved", "missed", "cancelled"],
  "survey.kind.": ["engagement", "satisfaction", "pulse", "exit", "other"],
  "learn.kind.": ["video", "link", "text", "file"],
  "learn.status.": ["requested", "registered", "in_progress", "completed", "withdrawn", "rejected"],
  "pol.cat.": ["policy", "procedure", "regulation", "handbook", "form"],
  "people.status.": ["active", "suspended", "left", "all"],
  "people.marital.": ["single", "married", "divorced", "widowed"],
  "people.payout.": ["bank", "wallet", "cash"],
  "people.err.": ["save", "pay", "no_email", "role", "file", "file_size", "file_type"],
  "contract.kind.": ["permanent", "fixed_term", "part_time", "remote", "flexible", "job_sharing"],
  "contract.alert.": ["probation_ending", "contract_ending", "raise_due"],
  "contract.err.": ["ends_before_start", "fixed_term_needs_end", "fixed_term_needs_reason", "probation_before_start", "probation_too_long", "probation_once_per_job", "hours_over_weekly_cap"],
  "set.tab.": ["sites", "org", "shifts", "holidays", "devices", "users", "rules"],
  "rule.": ["probation_max_months", "max_hours_day", "max_hours_week", "annual_leave_yr1", "annual_leave_yr2", "annual_leave_senior", "annual_leave_senior_yrs",
    "annual_leave_senior_age", "annual_leave_disabled", "carry_over_max_days", "grace_minutes", "overtime_min_minutes", "night_starts", "night_ends",
    "penalty_cap_days", "absence_consec_warn_days", "absence_year_warn_days", "face_match_threshold", "max_gps_accuracy_m", "biometric_retention_days"],
};
for (const [prefix, values] of Object.entries(families)) for (const v of values) used.add(prefix + v);

const missing = [...used].filter((k) => !have.has(k)).sort();
if (missing.length) console.log(missing.join("\n"));
console.error(`${missing.length} missing, ${used.size} used, ${have.size} in dictionaries`);
process.exit(missing.length ? 1 : 0);
