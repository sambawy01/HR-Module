// Copied from USALI-12 (src/finance/payroll-rules.ts). Keep the two in step.
/**
 * Payroll rule sets — the country-agnostic shape of statutory payroll rules, and
 * the pure selection of "the rules in force on a date".
 *
 * ⚠ NOTHING IN THIS FILE IS A NUMBER FROM ANY LAW. Rates, ceilings, brackets and
 * statutory funds are rows in `payroll_rule_sets` (migration 360), grouped by
 * jurisdiction; the Egyptian values are the separate pack in 361. This module
 * validates a row's `params` and refuses a malformed one rather than computing with
 * it — a missing ceiling read as "no ceiling" would be a silent over-deduction on
 * every high earner.
 *
 * Units, everywhere:
 *   · money   — bigint minor units (JSON: an integer STRING, e.g. "1670000");
 *   · rates   — integer parts per million (18.75% = 187500), so no float ever
 *               touches a money path (see money.ts for why);
 *   · multipliers — ppm of the base (1.35 = 1350000).
 */

export type RuleKind =
  | "social_insurance"
  | "income_tax"
  | "overtime"
  | "working_time"
  | "deduction_limits"
  | "contribution";

/** One row of `payroll_rule_sets`, as read from the database. */
export interface RuleRow {
  id: string;
  jurisdiction: string;
  kind: RuleKind;
  component: string;
  effectiveFrom: string; // YYYY-MM-DD
  revision: number;
  params: Record<string, unknown>;
  source: string;
  confidence: "high" | "medium" | "low";
  needsConfirmation: boolean;
}

export interface SocialInsuranceRules {
  employeeRatePpm: number;
  employerRatePpm: number;
  minInsurableMinor: bigint;
  maxInsurableMinor: bigint;
  /** Whether the employee's share is deducted before income tax. */
  employeeShareTaxDeductible: boolean;
}

export interface TaxBracket {
  /** Upper edge of the band (inclusive), annual; null = unbounded. */
  upToMinor: bigint | null;
  ratePpm: number;
}

export interface BracketExclusion {
  /** Annual taxable income STRICTLY above this… */
  incomeAboveMinor: bigint;
  /** …is taxed starting at this bracket: income from 0 up to that bracket's edge
   * is taxed at that bracket's rate, i.e. every lower bracket is withdrawn. */
  startBracketIndex: number;
}

export interface IncomeTaxRules {
  method: "annualised";
  periodsPerYear: number;
  personalExemptionAnnualMinor: bigint;
  /** Status-specific exemptions replacing the personal one (e.g. 'disabled'). */
  exemptionByStatus: Record<string, bigint>;
  /** The annual base is rounded DOWN to a multiple of this (1 = no rounding). */
  taxBaseRoundingMinor: bigint;
  brackets: TaxBracket[];
  bracketExclusions: BracketExclusion[];
}

export interface OvertimeRules {
  dayPpm: number;
  nightPpm: number;
  restDayPpm: number;
  holidayPpm: number;
}

export interface WorkingTimeRules {
  hoursPerDay: number;
  hoursPerWeek: number;
  /** A monthly salary's day rate is salary / this. */
  monthDaysDivisor: number;
}

export interface DeductionLimits {
  /** Loan instalments recovered in one period may not exceed this share of gross. */
  loanInstalmentMaxPpmOfGross: number | null;
  /** Penalties in one period may not exceed this many days' wage. */
  penaltyMaxDaysPerMonth: number | null;
}

export interface ContributionRule {
  code: string;
  nameEn: string;
  nameAr: string;
  base: "gross" | "insured_wage";
  employeeRatePpm: number;
  employerRatePpm: number;
  taxDeductible: boolean;
  enabledByDefault: boolean;
}

/** The rules in force for one jurisdiction on one date. */
export interface RuleSet {
  jurisdiction: string;
  asOf: string;
  socialInsurance: SocialInsuranceRules;
  incomeTax: IncomeTaxRules;
  overtime: OvertimeRules;
  workingTime: WorkingTimeRules;
  deductionLimits: DeductionLimits;
  /** Every contribution component in force (enabled or not). */
  contributions: ContributionRule[];
  /** The rows used, for the run's audit trail. */
  used: { id: string; kind: RuleKind; component: string; effectiveFrom: string; revision: number;
    source: string; confidence: string; needsConfirmation: boolean }[];
}

function fail(row: RuleRow, msg: string): never {
  throw new RangeError(
    `payroll rule ${row.jurisdiction}/${row.kind}${row.component ? `/${row.component}` : ""} ` +
      `effective ${row.effectiveFrom} (rev ${row.revision}, id ${row.id}): ${msg}`,
  );
}

function ppm(row: RuleRow, key: string, max = 100_000_000): number {
  const v = row.params[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > max) {
    fail(row, `${key} must be an integer number of parts per million in [0, ${max}], got ${JSON.stringify(v)}`);
  }
  return v;
}

function minor(row: RuleRow, key: string, value: unknown = row.params[key]): bigint {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    fail(row, `${key} must be a non-negative integer STRING of minor units, got ${JSON.stringify(value)}`);
  }
  return BigInt(value);
}

function bool(row: RuleRow, key: string): boolean {
  const v = row.params[key];
  if (typeof v !== "boolean") fail(row, `${key} must be a boolean, got ${JSON.stringify(v)}`);
  return v;
}

function posInt(row: RuleRow, key: string): number {
  const v = row.params[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) fail(row, `${key} must be a positive integer`);
  return v;
}

function text(row: RuleRow, key: string): string {
  const v = row.params[key];
  if (typeof v !== "string" || v.trim() === "") fail(row, `${key} must be a non-empty string`);
  return v;
}

export function parseSocialInsurance(row: RuleRow): SocialInsuranceRules {
  const r: SocialInsuranceRules = {
    employeeRatePpm: ppm(row, "employeeRatePpm", 1_000_000),
    employerRatePpm: ppm(row, "employerRatePpm", 1_000_000),
    minInsurableMinor: minor(row, "minInsurableMinor"),
    maxInsurableMinor: minor(row, "maxInsurableMinor"),
    employeeShareTaxDeductible: bool(row, "employeeShareTaxDeductible"),
  };
  if (r.maxInsurableMinor < r.minInsurableMinor) fail(row, "maxInsurableMinor is below minInsurableMinor");
  return r;
}

export function parseIncomeTax(row: RuleRow): IncomeTaxRules {
  if (row.params.method !== "annualised") {
    fail(row, `method ${JSON.stringify(row.params.method)} is not implemented (only "annualised")`);
  }
  const rawBrackets = row.params.brackets;
  if (!Array.isArray(rawBrackets) || rawBrackets.length === 0) fail(row, "brackets must be a non-empty array");
  const brackets: TaxBracket[] = rawBrackets.map((b: Record<string, unknown>, i) => {
    const isLast = i === rawBrackets.length - 1;
    const upToMinor = b?.upToMinor === null ? null : minor(row, `brackets[${i}].upToMinor`, b?.upToMinor);
    if (upToMinor === null && !isLast) fail(row, `brackets[${i}] is unbounded but is not the last bracket`);
    if (upToMinor !== null && isLast) fail(row, "the last bracket must be unbounded (upToMinor: null)");
    const r = b?.ratePpm;
    if (typeof r !== "number" || !Number.isInteger(r) || r < 0 || r > 1_000_000) {
      fail(row, `brackets[${i}].ratePpm must be an integer in [0, 1000000]`);
    }
    return { upToMinor, ratePpm: r };
  });
  for (let i = 1; i < brackets.length - 1; i += 1) {
    if ((brackets[i].upToMinor as bigint) <= (brackets[i - 1].upToMinor as bigint)) {
      fail(row, `brackets must ascend: bracket ${i} ends at or below bracket ${i - 1}`);
    }
  }
  const rawEx = row.params.bracketExclusions ?? [];
  if (!Array.isArray(rawEx)) fail(row, "bracketExclusions must be an array");
  const bracketExclusions: BracketExclusion[] = rawEx.map((x: Record<string, unknown>, i) => {
    const idx = x?.startBracketIndex;
    if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 1 || idx >= brackets.length) {
      fail(row, `bracketExclusions[${i}].startBracketIndex must index a bracket after the first`);
    }
    return { incomeAboveMinor: minor(row, `bracketExclusions[${i}].incomeAboveMinor`, x?.incomeAboveMinor), startBracketIndex: idx };
  });
  for (let i = 1; i < bracketExclusions.length; i += 1) {
    if (bracketExclusions[i].incomeAboveMinor <= bracketExclusions[i - 1].incomeAboveMinor
        || bracketExclusions[i].startBracketIndex <= bracketExclusions[i - 1].startBracketIndex) {
      fail(row, "bracketExclusions must ascend in both incomeAboveMinor and startBracketIndex");
    }
  }
  const rawStatus = row.params.exemptionByStatus ?? {};
  if (typeof rawStatus !== "object" || rawStatus === null || Array.isArray(rawStatus)) {
    fail(row, "exemptionByStatus must be an object");
  }
  const exemptionByStatus: Record<string, bigint> = {};
  for (const [k, v] of Object.entries(rawStatus as Record<string, unknown>)) {
    exemptionByStatus[k] = minor(row, `exemptionByStatus.${k}`, v);
  }
  const rounding = minor(row, "taxBaseRoundingMinor");
  if (rounding <= BigInt(0)) fail(row, "taxBaseRoundingMinor must be at least 1");
  return {
    method: "annualised",
    periodsPerYear: posInt(row, "periodsPerYear"),
    personalExemptionAnnualMinor: minor(row, "personalExemptionAnnualMinor"),
    exemptionByStatus,
    taxBaseRoundingMinor: rounding,
    brackets,
    bracketExclusions,
  };
}

export function parseOvertime(row: RuleRow): OvertimeRules {
  return {
    dayPpm: ppm(row, "dayPpm"),
    nightPpm: ppm(row, "nightPpm"),
    restDayPpm: ppm(row, "restDayPpm"),
    holidayPpm: ppm(row, "holidayPpm"),
  };
}

export function parseWorkingTime(row: RuleRow): WorkingTimeRules {
  return {
    hoursPerDay: posInt(row, "hoursPerDay"),
    hoursPerWeek: posInt(row, "hoursPerWeek"),
    monthDaysDivisor: posInt(row, "monthDaysDivisor"),
  };
}

export function parseDeductionLimits(row: RuleRow): DeductionLimits {
  const opt = (k: string) => (row.params[k] === null || row.params[k] === undefined ? null : ppm(row, k));
  const days = row.params.penaltyMaxDaysPerMonth;
  return {
    loanInstalmentMaxPpmOfGross: opt("loanInstalmentMaxPpmOfGross"),
    penaltyMaxDaysPerMonth: days === null || days === undefined ? null : posInt(row, "penaltyMaxDaysPerMonth"),
  };
}

export function parseContribution(row: RuleRow): ContributionRule {
  const base = row.params.base;
  if (base !== "gross" && base !== "insured_wage") fail(row, `base must be "gross" or "insured_wage"`);
  return {
    code: row.component,
    nameEn: text(row, "nameEn"),
    nameAr: text(row, "nameAr"),
    base,
    employeeRatePpm: ppm(row, "employeeRatePpm", 1_000_000),
    employerRatePpm: ppm(row, "employerRatePpm", 1_000_000),
    taxDeductible: bool(row, "taxDeductible"),
    enabledByDefault: bool(row, "enabledByDefault"),
  };
}

/**
 * The row in force for one (kind, component) on `asOf`: the latest effective_from
 * on or before the date, and within it the highest revision. PURE.
 */
export function inForce(rows: readonly RuleRow[], kind: RuleKind, component: string, asOf: string): RuleRow | null {
  let best: RuleRow | null = null;
  for (const r of rows) {
    if (r.kind !== kind || r.component !== component || r.effectiveFrom > asOf) continue;
    if (best === null || r.effectiveFrom > best.effectiveFrom
        || (r.effectiveFrom === best.effectiveFrom && r.revision > best.revision)) {
      best = r;
    }
  }
  return best;
}

/**
 * Selects and validates the complete rule set in force on `asOf`.
 *
 * ⚠ A MISSING REQUIRED KIND IS A REFUSAL, NOT A DEFAULT. A jurisdiction with no
 * income-tax row in force on the date would otherwise compute a net pay with no tax
 * withheld — plausible-looking and wrong. `deduction_limits` and contributions are
 * optional: a jurisdiction may legitimately have neither.
 */
export function selectRuleSet(rows: readonly RuleRow[], jurisdiction: string, asOf: string): RuleSet {
  const mine = rows.filter((r) => r.jurisdiction === jurisdiction);
  const used: RuleSet["used"] = [];
  const take = (kind: RuleKind, component = ""): RuleRow | null => {
    const r = inForce(mine, kind, component, asOf);
    if (r) {
      used.push({ id: r.id, kind, component, effectiveFrom: r.effectiveFrom, revision: r.revision,
        source: r.source, confidence: r.confidence, needsConfirmation: r.needsConfirmation });
    }
    return r;
  };
  const need = (kind: RuleKind): RuleRow => {
    const r = take(kind);
    if (!r) {
      throw new RangeError(
        `payroll: jurisdiction ${jurisdiction} has no ${kind} rules in force on ${asOf}. ` +
          "Refusing to compute pay without them rather than treating the gap as zero.",
      );
    }
    return r;
  };
  const si = parseSocialInsurance(need("social_insurance"));
  const tax = parseIncomeTax(need("income_tax"));
  const ot = parseOvertime(need("overtime"));
  const wt = parseWorkingTime(need("working_time"));
  const limRow = take("deduction_limits");
  const components = [...new Set(mine.filter((r) => r.kind === "contribution").map((r) => r.component))].sort();
  const contributions: ContributionRule[] = [];
  for (const c of components) {
    const r = take("contribution", c);
    if (r) contributions.push(parseContribution(r));
  }
  return {
    jurisdiction,
    asOf,
    socialInsurance: si,
    incomeTax: tax,
    overtime: ot,
    workingTime: wt,
    deductionLimits: limRow ? parseDeductionLimits(limRow) : { loanInstalmentMaxPpmOfGross: null, penaltyMaxDaysPerMonth: null },
    contributions,
    used,
  };
}
