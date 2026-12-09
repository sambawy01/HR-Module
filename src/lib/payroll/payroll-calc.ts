// Copied from USALI-12 (src/finance/payroll-calc.ts). Keep the two in step: a payslip here must equal a run there.
/**
 * Payroll calculators — PURE. No database, no clock, no jurisdiction constant.
 *
 * gross → social insurance (employee / employer) → taxable income → monthly income
 * tax (annualised method) → other contributions → loans and deductions → net.
 *
 * ⚠ ROUNDING, STATED ONCE AND APPLIED EVERYWHERE (docs/PAYROLL.md §5):
 *   1. Money is bigint minor units end to end. A rate is integer ppm; a quantity
 *      (hours, days, minutes) is an integer count of THOUSANDTHS ("2.5" h = 2500).
 *   2. Every amount derived from a rate or a quantity is computed as ONE exact
 *      integer fraction and rounded ONCE, half away from zero (`divRoundHalfUp`,
 *      PostgreSQL's `round(numeric)`). An overtime hour is
 *      base × hours × multiplier / (30 × 8 × 1000 × 10^6) — the hourly rate is never
 *      rounded first, because a rounded hourly rate multiplied by 20 hours carries
 *      20× its rounding error.
 *   3. The annual income-tax base is rounded DOWN to the jurisdiction's
 *      `taxBaseRoundingMinor` (EG: EGP 10) — tax law rounds the base, not the tax.
 *   4. Annual tax is the sum over bands of slice × rate, as one fraction, rounded
 *      once; the monthly withholding is annual tax / periodsPerYear, rounded once.
 *   5. SI shares are each rounded once from the bounded insurable wage.
 * Totals are sums of already-rounded items, so a register always foots.
 */
import { divRoundHalfUp } from "./money";
import type { ContributionRule, IncomeTaxRules, RuleSet, SocialInsuranceRules } from "./payroll-rules";

const ZERO = BigInt(0);
const MILLI = BigInt(1000);
const PPM = BigInt(1_000_000);

export type PayType = "monthly" | "daily" | "hourly";
export type TaxStatus = "standard" | "disabled" | "exempt";

export const QUANTITY_KINDS = [
  "worked_days", "worked_hours", "overtime_day", "overtime_night", "rest_day_hours",
  "holiday_hours", "absence_days", "lateness_minutes",
] as const;
export const AMOUNT_KINDS = ["bonus", "one_off_allowance", "penalty", "deduction"] as const;
export type InputKind = (typeof QUANTITY_KINDS)[number] | (typeof AMOUNT_KINDS)[number];

export function isInputKind(k: unknown): k is InputKind {
  return typeof k === "string"
    && ((QUANTITY_KINDS as readonly string[]).includes(k) || (AMOUNT_KINDS as readonly string[]).includes(k));
}
export function isQuantityKind(k: InputKind): boolean {
  return (QUANTITY_KINDS as readonly string[]).includes(k);
}

/** "2.5" → 2500n. At most three decimals; no sign, no exponent. */
export function parseQuantityMilli(s: string): bigint {
  const t = String(s).trim();
  const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec(t);
  if (!m) throw new RangeError(`quantity must be a plain decimal with at most 3 decimals, got ${JSON.stringify(s)}`);
  return BigInt(m[1]) * MILLI + BigInt((m[2] ?? "").padEnd(3, "0"));
}

/** 2500n → "2.500". */
export function formatMilli(m: bigint): string {
  const neg = m < ZERO;
  const a = neg ? -m : m;
  return `${neg ? "-" : ""}${a / MILLI}.${(a % MILLI).toString().padStart(3, "0")}`;
}

/** amount × ppm / 10^6, rounded once. */
export function applyPpm(amountMinor: bigint, ratePpm: number): bigint {
  return divRoundHalfUp(amountMinor * BigInt(ratePpm), PPM);
}

function dayNumber(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

/** Inclusive day count of the overlap of [a0,a1] and [b0,b1]; 0 when disjoint. */
export function overlapDays(a0: string, a1: string, b0: string, b1: string | null): number {
  const s = Math.max(dayNumber(a0), dayNumber(b0));
  const e = Math.min(dayNumber(a1), b1 === null ? Infinity : dayNumber(b1));
  return e < s ? 0 : e - s + 1;
}

/* ------------------------------------------------------------ social insurance */

export interface SiResult {
  baseMinor: bigint;
  employeeMinor: bigint;
  employerMinor: bigint;
  clamped: "floor" | "ceiling" | null;
}

/** Bounds the insurable wage to [min, max] and applies both shares. */
export function socialInsurance(insurableMinor: bigint, rules: SocialInsuranceRules): SiResult {
  let base = insurableMinor;
  let clamped: SiResult["clamped"] = null;
  if (base < rules.minInsurableMinor) { base = rules.minInsurableMinor; clamped = "floor"; }
  if (base > rules.maxInsurableMinor) { base = rules.maxInsurableMinor; clamped = "ceiling"; }
  return {
    baseMinor: base,
    employeeMinor: applyPpm(base, rules.employeeRatePpm),
    employerMinor: applyPpm(base, rules.employerRatePpm),
    clamped,
  };
}

/* ------------------------------------------------------------------ income tax */

export interface AnnualTaxResult {
  exemptionMinor: bigint;
  /** Annual taxable income after the exemption, before rounding. */
  afterExemptionMinor: bigint;
  /** The rounded base the brackets were applied to. */
  baseMinor: bigint;
  /** Which bracket the computation started at (0 = no bracket exclusion). */
  startBracketIndex: number;
  taxMinor: bigint;
}

/**
 * Annual income tax on an annual taxable income (before the personal exemption).
 *
 * The bracket exclusion ("tapering") is data: for a base strictly above an
 * exclusion's threshold, tax starts at `startBracketIndex` — income from zero up to
 * that bracket's upper edge is taxed at that bracket's rate.
 */
export function annualIncomeTax(annualTaxableMinor: bigint, rules: IncomeTaxRules, status: TaxStatus): AnnualTaxResult {
  const exemption = rules.exemptionByStatus[status] ?? rules.personalExemptionAnnualMinor;
  const after = annualTaxableMinor > exemption ? annualTaxableMinor - exemption : ZERO;
  const base = after - (after % rules.taxBaseRoundingMinor);
  let start = 0;
  for (const ex of rules.bracketExclusions) if (base > ex.incomeAboveMinor) start = ex.startBracketIndex;
  let numerator = ZERO;
  let lower = ZERO;
  for (let i = start; i < rules.brackets.length; i += 1) {
    if (base <= lower) break;
    const upper = rules.brackets[i].upToMinor;
    const top = upper === null || base < upper ? base : upper;
    numerator += (top - lower) * BigInt(rules.brackets[i].ratePpm);
    if (upper === null) break;
    lower = upper;
  }
  return {
    exemptionMinor: exemption,
    afterExemptionMinor: after,
    baseMinor: base,
    startBracketIndex: start,
    taxMinor: divRoundHalfUp(numerator, PPM),
  };
}

export interface MonthlyTaxResult extends AnnualTaxResult {
  annualTaxableMinor: bigint;
  monthlyTaxMinor: bigint;
}

/**
 * The ANNUALISED method: the month's taxable income × periodsPerYear, taxed as a
 * year, divided back by periodsPerYear. A simplification of the year-end
 * settlement (docs/PAYROLL.md §6): a salary that varies month to month is
 * withheld on each month's own annualisation, with no cumulative true-up.
 */
export function monthlyIncomeTax(monthlyTaxableMinor: bigint, rules: IncomeTaxRules, status: TaxStatus): MonthlyTaxResult {
  const periods = BigInt(rules.periodsPerYear);
  const annual = (monthlyTaxableMinor > ZERO ? monthlyTaxableMinor : ZERO) * periods;
  if (status === "exempt") {
    return { exemptionMinor: ZERO, afterExemptionMinor: ZERO, baseMinor: ZERO, startBracketIndex: 0,
      taxMinor: ZERO, annualTaxableMinor: annual, monthlyTaxMinor: ZERO };
  }
  const a = annualIncomeTax(annual, rules, status);
  return { ...a, annualTaxableMinor: annual, monthlyTaxMinor: divRoundHalfUp(a.taxMinor, periods) };
}

/* ------------------------------------------------------------- one employee */

export interface CalcInput {
  kind: InputKind;
  quantityMilli?: bigint | null;
  amountMinor?: bigint | null;
  description?: string;
}

export interface CalcAllowance {
  code: string;
  nameEn: string;
  nameAr: string;
  amountMinor: bigint;
  taxable: boolean;
  insurable: boolean;
}

export interface CalcLoan {
  loanId: string;
  kind: "advance" | "loan";
  instalmentMinor: bigint;
  remainingMinor: bigint;
}

export interface EmployeePayInput {
  periodStart: string;
  periodEnd: string;
  hireDate: string;
  terminationDate: string | null;
  taxStatus: TaxStatus;
  siEnrolled: boolean;
  payType: PayType;
  baseMinor: bigint;
  insuredWageMinor: bigint | null;
  allowances: readonly CalcAllowance[];
  inputs: readonly CalcInput[];
  loans: readonly CalcLoan[];
  rules: RuleSet;
  /** Contribution component codes to apply. */
  enabledContributions: readonly string[];
}

export interface PayItem {
  code: string;
  category: "earning" | "deduction" | "employer";
  labelEn: string;
  labelAr: string;
  amountMinor: bigint;
  quantityMilli: bigint | null;
  loanId: string | null;
}

export interface PayTotals {
  grossMinor: bigint;
  taxableGrossMinor: bigint;
  siBaseMinor: bigint;
  siEmployeeMinor: bigint;
  siEmployerMinor: bigint;
  monthlyTaxableMinor: bigint;
  annualTaxableMinor: bigint;
  incomeTaxMinor: bigint;
  contribEmployeeMinor: bigint;
  contribEmployerMinor: bigint;
  loanMinor: bigint;
  otherDeductionsMinor: bigint;
  netMinor: bigint;
}

export interface PayResult {
  daysEmployed: number;
  items: PayItem[];
  totals: PayTotals;
  tax: MonthlyTaxResult;
  si: SiResult | null;
  warnings: string[];
}

const LABELS: Record<string, [string, string]> = {
  base_pay: ["Basic pay", "الأجر الأساسي"],
  worked_days: ["Days worked", "أيام العمل"],
  worked_hours: ["Hours worked", "ساعات العمل"],
  overtime_day: ["Overtime (day)", "عمل إضافي نهاري"],
  overtime_night: ["Overtime (night)", "عمل إضافي ليلي"],
  rest_day_hours: ["Work on rest day", "العمل في يوم الراحة"],
  holiday_hours: ["Work on official holiday", "العمل في العطلات الرسمية"],
  absence_days: ["Unpaid absence", "غياب بدون أجر"],
  lateness_minutes: ["Lateness", "التأخير"],
  bonus: ["Bonus", "مكافأة"],
  one_off_allowance: ["Allowance (one-off)", "بدل لمرة واحدة"],
  penalty: ["Penalty", "جزاءات"],
  deduction: ["Other deduction", "استقطاعات أخرى"],
  si_employee: ["Social insurance (employee share)", "التأمينات الاجتماعية (حصة العامل)"],
  si_employer: ["Social insurance (employer share)", "التأمينات الاجتماعية (حصة صاحب العمل)"],
  income_tax: ["Salary income tax", "ضريبة كسب العمل"],
  advance: ["Salary advance recovery", "استرداد سلفة"],
  loan: ["Loan instalment", "قسط قرض"],
};

function label(code: string): [string, string] {
  return LABELS[code] ?? [code, code];
}

/**
 * One employee's pay for one period. Throws RangeError — naming the rule — for an
 * input the rules forbid (a penalty over the statutory cap, a negative net, an input
 * kind that does not apply to the pay type) rather than clamping it silently.
 */
export function computeEmployeePay(p: EmployeePayInput): PayResult {
  const warnings: string[] = [];
  const items: PayItem[] = [];
  const wt = p.rules.workingTime;
  const hpd = BigInt(wt.hoursPerDay);
  const divisor = BigInt(wt.monthDaysDivisor);
  const base = p.baseMinor;

  // The exact rates, as (numerator base, denominator) — never rounded on their own.
  //   day rate  = base × dayMul / dayDen      hour rate = base / hourDen
  const dayMul = p.payType === "hourly" ? hpd : BigInt(1);
  const dayDen = p.payType === "monthly" ? divisor : BigInt(1);
  const hourDen = p.payType === "monthly" ? divisor * hpd : p.payType === "daily" ? hpd : BigInt(1);

  const periodDays = overlapDays(p.periodStart, p.periodEnd, p.periodStart, p.periodEnd);
  const daysEmployed = overlapDays(p.periodStart, p.periodEnd, p.hireDate, p.terminationDate);
  if (daysEmployed === 0) {
    throw new RangeError("computeEmployeePay: the employee was not employed in this period");
  }
  const partial = daysEmployed < periodDays;

  const add = (code: string, category: PayItem["category"], amountMinor: bigint,
    extra: { quantityMilli?: bigint | null; loanId?: string | null; labels?: [string, string] } = {}) => {
    const [en, ar] = extra.labels ?? label(code);
    items.push({ code, category, labelEn: en, labelAr: ar, amountMinor,
      quantityMilli: extra.quantityMilli ?? null, loanId: extra.loanId ?? null });
  };

  const sumQty = (kind: InputKind) => p.inputs.filter((i) => i.kind === kind)
    .reduce((a, i) => a + (i.quantityMilli ?? ZERO), ZERO);
  const sumAmt = (kind: InputKind) => p.inputs.filter((i) => i.kind === kind)
    .reduce((a, i) => a + (i.amountMinor ?? ZERO), ZERO);

  for (const i of p.inputs) {
    if (i.kind === "worked_days" && p.payType !== "daily") {
      throw new RangeError(`worked_days applies to daily-paid employees; this one is ${p.payType}`);
    }
    if (i.kind === "worked_hours" && p.payType !== "hourly") {
      throw new RangeError(`worked_hours applies to hourly-paid employees; this one is ${p.payType}`);
    }
    if (i.kind === "absence_days" && p.payType !== "monthly") {
      throw new RangeError(`absence_days applies to monthly-paid employees; a ${p.payType} employee is simply paid for the time worked`);
    }
  }

  /* ---- earnings ---- */
  let taxableGross = ZERO;
  let gross = ZERO;
  const earn = (code: string, amount: bigint, taxable: boolean, extra: Parameters<typeof add>[3] = {}) => {
    if (amount === ZERO && !extra.quantityMilli) return;
    add(code, "earning", amount, extra);
    gross += amount;
    if (taxable) taxableGross += amount;
  };

  if (p.payType === "monthly") {
    // A partial month (joiner or leaver) is paid by the day: base × days / divisor,
    // never more than the full salary.
    let basePay = base;
    if (partial) {
      basePay = divRoundHalfUp(base * BigInt(daysEmployed), divisor);
      if (basePay > base) basePay = base;
      warnings.push(`partial month: ${daysEmployed} of ${periodDays} days employed`);
    }
    earn("base_pay", basePay, true, { quantityMilli: partial ? BigInt(daysEmployed) * MILLI : null });
  } else if (p.payType === "daily") {
    const d = sumQty("worked_days");
    if (d === ZERO) warnings.push("daily-paid employee with no worked_days input: basic pay is zero");
    earn("base_pay", divRoundHalfUp(base * d, MILLI), true, { quantityMilli: d, labels: label("worked_days") });
  } else {
    const h = sumQty("worked_hours");
    if (h === ZERO) warnings.push("hourly-paid employee with no worked_hours input: basic pay is zero");
    earn("base_pay", divRoundHalfUp(base * h, MILLI), true, { quantityMilli: h, labels: label("worked_hours") });
  }

  let insurableAllowances = ZERO;
  for (const a of p.allowances) {
    const amt = p.payType === "monthly" && partial
      ? divRoundHalfUp(a.amountMinor * BigInt(daysEmployed), divisor) : a.amountMinor;
    const capped = amt > a.amountMinor ? a.amountMinor : amt;
    earn(`allowance:${a.code}`, capped, a.taxable, { labels: [a.nameEn, a.nameAr || a.nameEn] });
    if (a.insurable) insurableAllowances += a.amountMinor;
  }

  const hourly = (kind: InputKind, multPpm: number) => {
    const q = sumQty(kind);
    if (q === ZERO) return;
    earn(kind, divRoundHalfUp(base * q * BigInt(multPpm), hourDen * MILLI * PPM), true, { quantityMilli: q });
  };
  hourly("overtime_day", p.rules.overtime.dayPpm);
  hourly("overtime_night", p.rules.overtime.nightPpm);
  hourly("rest_day_hours", p.rules.overtime.restDayPpm);
  hourly("holiday_hours", p.rules.overtime.holidayPpm);

  earn("bonus", sumAmt("bonus"), true);
  earn("one_off_allowance", sumAmt("one_off_allowance"), true);

  // Time not worked and penalties reduce gross (they are wage not earned / withheld).
  const absent = sumQty("absence_days");
  if (absent > ZERO) {
    earn("absence_days", -divRoundHalfUp(base * absent, dayDen * MILLI), true, { quantityMilli: absent });
  }
  const late = sumQty("lateness_minutes");
  if (late > ZERO) {
    earn("lateness_minutes", -divRoundHalfUp(base * late, hourDen * BigInt(60) * MILLI), true, { quantityMilli: late });
  }
  const penalty = sumAmt("penalty");
  if (penalty > ZERO) {
    const maxDays = p.rules.deductionLimits.penaltyMaxDaysPerMonth;
    if (maxDays !== null) {
      const cap = divRoundHalfUp(base * dayMul * BigInt(maxDays), dayDen);
      if (penalty > cap) {
        throw new RangeError(
          `penalties of ${penalty} exceed the ${p.rules.jurisdiction} limit of ${maxDays} days' wage (${cap}) for one period`,
        );
      }
    }
    earn("penalty", -penalty, true);
  }

  if (gross < ZERO) {
    throw new RangeError(`gross pay would be negative (${gross}): absences, lateness and penalties exceed the pay for the period`);
  }

  /* ---- social insurance ---- */
  let si: SiResult | null = null;
  if (p.siEnrolled) {
    const insurable = p.insuredWageMinor
      ?? (p.payType === "monthly" ? base + insurableAllowances : gross);
    si = socialInsurance(insurable, p.rules.socialInsurance);
    if (si.clamped) warnings.push(`insurable wage ${insurable} bounded to the ${si.clamped} ${si.baseMinor}`);
  }
  let siEmployee = si?.employeeMinor ?? ZERO;
  const siEmployer = si?.employerMinor ?? ZERO;

  /* ---- other statutory contributions ---- */
  let contribEe = ZERO;
  let contribEr = ZERO;
  let contribDeductible = ZERO;
  const contribItems: [ContributionRule, bigint, bigint][] = [];
  for (const c of p.rules.contributions) {
    if (!p.enabledContributions.includes(c.code)) continue;
    const cbase = c.base === "gross" ? gross : (si?.baseMinor ?? ZERO);
    const ee = applyPpm(cbase, c.employeeRatePpm);
    const er = applyPpm(cbase, c.employerRatePpm);
    contribEe += ee;
    contribEr += er;
    if (c.taxDeductible) contribDeductible += ee;
    contribItems.push([c, ee, er]);
  }

  /* ---- income tax ---- */
  const siDeductible = p.rules.socialInsurance.employeeShareTaxDeductible ? siEmployee : ZERO;
  let monthlyTaxable = taxableGross - siDeductible - contribDeductible;
  if (monthlyTaxable < ZERO) monthlyTaxable = ZERO;
  const tax = monthlyIncomeTax(monthlyTaxable, p.rules.incomeTax, p.taxStatus);

  // ⚠ F-069: THE SI FLOOR CAN EXCEED THE PAY (a zero-hours daily worker, a fully unpaid
  // month), and refusing here aborts the whole run for everyone. Decision (default): the
  // employee's statutory shares are deducted only up to the pay, net is zero, and the line
  // is flagged so the accountant settles the shortfall. Employer shares are unchanged.
  let room = gross - tax.monthlyTaxMinor;
  if (room >= ZERO && siEmployee + contribEe > room) {
    const due = siEmployee + contribEe;
    if (siEmployee > room) siEmployee = room;
    room -= siEmployee;
    contribEe = ZERO;
    for (const item of contribItems) {
      if (item[1] > room) item[1] = room;
      room -= item[1];
      contribEe += item[1];
    }
    warnings.push(
      `statutory employee deductions of ${due} exceed the pay available (${gross - tax.monthlyTaxMinor}); ` +
        `${siEmployee + contribEe} deducted, ${due - siEmployee - contribEe} not deducted and net pay is zero — confirm the treatment of the shortfall`,
    );
  }

  /* ---- deductions ---- */
  if (siEmployee > ZERO) add("si_employee", "deduction", siEmployee);
  if (tax.monthlyTaxMinor > ZERO) add("income_tax", "deduction", tax.monthlyTaxMinor);
  for (const [c, ee] of contribItems) {
    if (ee > ZERO) add(`contribution:${c.code}`, "deduction", ee, { labels: [c.nameEn, c.nameAr] });
  }
  const otherDeductions = sumAmt("deduction");
  if (otherDeductions > ZERO) add("deduction", "deduction", otherDeductions);

  const beforeLoans = gross - siEmployee - tax.monthlyTaxMinor - contribEe - otherDeductions;
  if (beforeLoans < ZERO) {
    throw new RangeError(`net pay would be negative (${beforeLoans}) before any loan recovery — the deductions exceed the pay`);
  }

  // Loans: the scheduled instalment, never more than what remains, within the
  // statutory share of gross, and never pushing net below zero. A shortfall carries
  // forward (the balance simply stays outstanding) and is reported as a warning.
  const loanCapPpm = p.rules.deductionLimits.loanInstalmentMaxPpmOfGross;
  let loanRoom = loanCapPpm === null ? beforeLoans : applyPpm(gross, loanCapPpm);
  if (loanRoom > beforeLoans) loanRoom = beforeLoans;
  let loanTotal = ZERO;
  for (const l of p.loans) {
    const due = l.instalmentMinor < l.remainingMinor ? l.instalmentMinor : l.remainingMinor;
    if (due <= ZERO) continue;
    const take = due < loanRoom ? due : loanRoom;
    if (take < due) {
      warnings.push(`${l.kind} ${l.loanId}: instalment ${due} reduced to ${take} (deduction limit / net pay); the rest stays outstanding`);
    }
    if (take > ZERO) {
      add(l.kind, "deduction", take, { loanId: l.loanId });
      loanTotal += take;
      loanRoom -= take;
    }
  }

  /* ---- employer costs (not deducted from the employee) ---- */
  if (siEmployer > ZERO) add("si_employer", "employer", siEmployer);
  for (const [c, , er] of contribItems) {
    if (er > ZERO) add(`contribution:${c.code}:employer`, "employer", er, { labels: [`${c.nameEn} (employer)`, `${c.nameAr} (صاحب العمل)`] });
  }

  const net = beforeLoans - loanTotal;
  return {
    daysEmployed,
    items,
    si,
    tax,
    warnings,
    totals: {
      grossMinor: gross,
      taxableGrossMinor: taxableGross,
      siBaseMinor: si?.baseMinor ?? ZERO,
      siEmployeeMinor: siEmployee,
      siEmployerMinor: siEmployer,
      monthlyTaxableMinor: monthlyTaxable,
      annualTaxableMinor: tax.annualTaxableMinor,
      incomeTaxMinor: tax.monthlyTaxMinor,
      contribEmployeeMinor: contribEe,
      contribEmployerMinor: contribEr,
      loanMinor: loanTotal,
      otherDeductionsMinor: otherDeductions,
      netMinor: net,
    },
  };
}

/** YYYY-MM → first and last day. */
export function periodBounds(periodCode: string): { start: string; end: string } {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(periodCode);
  if (!m) throw new RangeError(`period must be YYYY-MM, got ${JSON.stringify(periodCode)}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { start: `${m[1]}-${m[2]}-01`, end: `${m[1]}-${m[2]}-${String(last).padStart(2, "0")}` };
}
