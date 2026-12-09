/** The dated HR rules row (db: hr_rules). Every legal figure comes from here. */
export interface HrRules {
  effectiveFrom: string;
  probationMaxMonths: number;
  maxHoursDay: number;
  maxHoursWeek: number;
  annualLeaveYr1: number;
  annualLeaveYr2: number;
  annualLeaveSenior: number;
  annualLeaveSeniorYrs: number;
  annualLeaveSeniorAge: number;
  annualLeaveDisabled: number;
  carryOverMaxDays: number;
  graceMinutes: number;
  overtimeMinMinutes: number;
  nightStarts: string;
  nightEnds: string;
  penaltyCapDays: number;
  absenceConsecWarnDays: number;
  absenceYearWarnDays: number;
  faceMatchThreshold: number;
  maxGpsAccuracyM: number;
  biometricRetentionDays: number;
}

export const DEFAULT_RULES: HrRules = {
  effectiveFrom: "2025-09-01",
  probationMaxMonths: 3, maxHoursDay: 8, maxHoursWeek: 48,
  annualLeaveYr1: 15, annualLeaveYr2: 21, annualLeaveSenior: 30, annualLeaveSeniorYrs: 10,
  annualLeaveSeniorAge: 50, annualLeaveDisabled: 45, carryOverMaxDays: 0,
  graceMinutes: 10, overtimeMinMinutes: 30, nightStarts: "19:00", nightEnds: "07:00",
  penaltyCapDays: 5, absenceConsecWarnDays: 10, absenceYearWarnDays: 20,
  faceMatchThreshold: 0.5, maxGpsAccuracyM: 100, biometricRetentionDays: 90,
};

/** The row in force on `day`: the latest whose effective_from is on or before it. */
export function rulesInForce(rows: readonly HrRules[], day: string): HrRules {
  let best: HrRules | null = null;
  for (const r of rows) if (r.effectiveFrom <= day && (!best || r.effectiveFrom > best.effectiveFrom)) best = r;
  if (!best) throw new Error(`no HR rules in force on ${day}`);
  return best;
}

export function rulesFromRow(r: Record<string, unknown>): HrRules {
  const t = (v: unknown) => String(v).slice(0, 5);
  const d = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
  return {
    effectiveFrom: d(r.effective_from),
    probationMaxMonths: Number(r.probation_max_months), maxHoursDay: Number(r.max_hours_day),
    maxHoursWeek: Number(r.max_hours_week), annualLeaveYr1: Number(r.annual_leave_yr1),
    annualLeaveYr2: Number(r.annual_leave_yr2), annualLeaveSenior: Number(r.annual_leave_senior),
    annualLeaveSeniorYrs: Number(r.annual_leave_senior_yrs), annualLeaveSeniorAge: Number(r.annual_leave_senior_age),
    annualLeaveDisabled: Number(r.annual_leave_disabled), carryOverMaxDays: Number(r.carry_over_max_days),
    graceMinutes: Number(r.grace_minutes), overtimeMinMinutes: Number(r.overtime_min_minutes),
    nightStarts: t(r.night_starts), nightEnds: t(r.night_ends), penaltyCapDays: Number(r.penalty_cap_days),
    absenceConsecWarnDays: Number(r.absence_consec_warn_days), absenceYearWarnDays: Number(r.absence_year_warn_days),
    faceMatchThreshold: Number(r.face_match_threshold), maxGpsAccuracyM: Number(r.max_gps_accuracy_m),
    biometricRetentionDays: Number(r.biometric_retention_days),
  };
}
