/**
 * Payroll calculators — hand-worked examples.
 *
 * Every expected figure below was worked by hand (the working is in the comment
 * beside it) from the rule VALUES in the fixture, which copies the EG pack rows of
 * migration 361 for 2026. The DB suite (tests/db/payroll.test.mjs) re-runs the
 * headline example against the pack as actually shipped, so a drift between this
 * fixture and 361 is caught there.
 *
 * WHY these tests matter: each one pins a rule that, if the engine got it wrong,
 * would mis-pay a real person in a way nobody would notice on a payslip — a tax
 * bracket edge, the SI floor/ceiling, the bracket-exclusion cliff, the rounding
 * order, the loan cap.
 */
import { describe, expect, it } from "vitest";
import {
  annualIncomeTax, computeEmployeePay, monthlyIncomeTax, parseQuantityMilli, periodBounds, socialInsurance,
  type EmployeePayInput,
} from "../../src/lib/payroll/payroll-calc";
import { selectRuleSet, type RuleRow } from "../../src/lib/payroll/payroll-rules";

const E = (egp: number | string) => {
  // EGP → piasters, exactly (string arithmetic, no float): "592.50" → 59250n.
  const [w, f = ""] = String(egp).split(".");
  return BigInt(w) * BigInt(100) + BigInt((f + "00").slice(0, 2));
};

let n = 0;
const row = (kind: RuleRow["kind"], effectiveFrom: string, params: Record<string, unknown>, component = "", revision = 1): RuleRow => ({
  id: String(++n), jurisdiction: "EG", kind, component, effectiveFrom, revision, params,
  source: "test fixture (copy of 361)", confidence: "medium", needsConfirmation: true,
});

const law7of2024 = {
  method: "annualised", periodsPerYear: 12, personalExemptionAnnualMinor: "2000000",
  exemptionByStatus: { disabled: "3000000" }, taxBaseRoundingMinor: "1000",
  brackets: [
    { upToMinor: "4000000", ratePpm: 0 }, { upToMinor: "5500000", ratePpm: 100000 },
    { upToMinor: "7000000", ratePpm: 150000 }, { upToMinor: "20000000", ratePpm: 200000 },
    { upToMinor: "40000000", ratePpm: 225000 }, { upToMinor: "120000000", ratePpm: 250000 },
    { upToMinor: null, ratePpm: 275000 }],
  bracketExclusions: [
    { incomeAboveMinor: "60000000", startBracketIndex: 1 }, { incomeAboveMinor: "70000000", startBracketIndex: 2 },
    { incomeAboveMinor: "80000000", startBracketIndex: 3 }, { incomeAboveMinor: "90000000", startBracketIndex: 4 },
    { incomeAboveMinor: "120000000", startBracketIndex: 5 }],
};
const law30of2023 = {
  ...law7of2024, personalExemptionAnnualMinor: "1500000", exemptionByStatus: { disabled: "2250000" },
  brackets: [
    { upToMinor: "3000000", ratePpm: 0 }, { upToMinor: "4500000", ratePpm: 100000 },
    { upToMinor: "6000000", ratePpm: 150000 }, { upToMinor: "20000000", ratePpm: 200000 },
    { upToMinor: "40000000", ratePpm: 225000 }, { upToMinor: "120000000", ratePpm: 250000 },
    { upToMinor: null, ratePpm: 275000 }],
};

const ROWS: RuleRow[] = [
  row("social_insurance", "2024-01-01", { employeeRatePpm: 110000, employerRatePpm: 187500, minInsurableMinor: "200000", maxInsurableMinor: "1260000", employeeShareTaxDeductible: true }),
  row("social_insurance", "2025-01-01", { employeeRatePpm: 110000, employerRatePpm: 187500, minInsurableMinor: "230000", maxInsurableMinor: "1450000", employeeShareTaxDeductible: true }),
  row("social_insurance", "2026-01-01", { employeeRatePpm: 110000, employerRatePpm: 187500, minInsurableMinor: "270000", maxInsurableMinor: "1670000", employeeShareTaxDeductible: true }),
  row("income_tax", "2024-01-01", law30of2023),
  row("income_tax", "2024-03-01", law7of2024),
  row("overtime", "2020-01-01", { dayPpm: 1350000, nightPpm: 1700000, restDayPpm: 1000000, holidayPpm: 2000000 }),
  row("working_time", "2020-01-01", { hoursPerDay: 8, hoursPerWeek: 48, monthDaysDivisor: 30 }),
  row("deduction_limits", "2020-01-01", { loanInstalmentMaxPpmOfGross: 100000, penaltyMaxDaysPerMonth: 5 }),
  row("contribution", "2021-01-01", { nameEn: "Martyrs' Families Fund", nameAr: "صندوق تكريم الشهداء", base: "gross", employeeRatePpm: 500, employerRatePpm: 0, taxDeductible: false, enabledByDefault: true }, "martyrs_fund"),
];

const RULES_2026 = selectRuleSet(ROWS, "EG", "2026-01-31");
const TAX = RULES_2026.incomeTax;

function pay(over: Partial<EmployeePayInput>) {
  return computeEmployeePay({
    periodStart: "2026-01-01", periodEnd: "2026-01-31", hireDate: "2020-01-01", terminationDate: null,
    taxStatus: "standard", siEnrolled: true, payType: "monthly", baseMinor: E(10000), insuredWageMinor: null,
    allowances: [], inputs: [], loans: [], rules: RULES_2026, enabledContributions: ["martyrs_fund"],
    ...over,
  });
}

describe("the headline example — EGP 10,000 a month, January 2026", () => {
  const r = pay({});
  it("social insurance: 11% and 18.75% of 10,000", () => {
    expect(r.totals.siEmployeeMinor).toBe(E("1100.00"));
    expect(r.totals.siEmployerMinor).toBe(E("1875.00"));
  });
  it("tax: (10,000 − 1,100) × 12 − 20,000 = 86,800 → 15,000×10% + 15,000×15% + 16,800×20% = 7,110 / 12 = 592.50", () => {
    expect(r.totals.monthlyTaxableMinor).toBe(E(8900));
    expect(r.tax.baseMinor).toBe(E(86800));
    expect(r.tax.taxMinor).toBe(E(7110));
    expect(r.totals.incomeTaxMinor).toBe(E("592.50"));
  });
  it("Martyrs' Fund 0.05% of gross = 5.00, not tax-deductible", () => {
    expect(r.totals.contribEmployeeMinor).toBe(E(5));
  });
  it("net = 10,000 − 1,100 − 592.50 − 5 = 8,302.50, and the items foot to it", () => {
    expect(r.totals.netMinor).toBe(E("8302.50"));
    const earn = r.items.filter((i) => i.category === "earning").reduce((a, i) => a + i.amountMinor, BigInt(0));
    const ded = r.items.filter((i) => i.category === "deduction").reduce((a, i) => a + i.amountMinor, BigInt(0));
    expect(earn - ded).toBe(r.totals.netMinor);
  });
});

describe("income tax at the bracket edges (Law 7/2024 values)", () => {
  // annual taxable BEFORE the 20,000 exemption → after
  it("after-exemption income of exactly 40,000 pays nothing; 40,010 pays 1.00 (10 × 10%)", () => {
    expect(annualIncomeTax(E(60000), TAX, "standard").taxMinor).toBe(E(0));
    expect(annualIncomeTax(E(60010), TAX, "standard").taxMinor).toBe(E(1));
  });
  it("the base is rounded DOWN to EGP 10: 40,019.99 is taxed as 40,010", () => {
    const t = annualIncomeTax(E("60019.99"), TAX, "standard");
    expect(t.baseMinor).toBe(E(40010));
    expect(t.taxMinor).toBe(E(1));
  });
  it("exactly 600,000: the full ladder = 0 + 1,500 + 2,250 + 26,000 + 45,000 + 50,000 = 124,750", () => {
    const t = annualIncomeTax(E(620000), TAX, "standard");
    expect(t.startBracketIndex).toBe(0);
    expect(t.taxMinor).toBe(E(124750));
  });
  it("600,010: the 0% band is withdrawn — 55,000×10% … + 200,010×25% = 128,752.50 (a 4,002.50 cliff)", () => {
    const t = annualIncomeTax(E(620010), TAX, "standard");
    expect(t.startBracketIndex).toBe(1);
    expect(t.taxMinor).toBe(E("128752.50"));
  });
  it("700,000 vs 700,010: 153,750 then 156,502.50 (70,000 at 15% from zero)", () => {
    expect(annualIncomeTax(E(720000), TAX, "standard").taxMinor).toBe(E(153750));
    const t = annualIncomeTax(E(720010), TAX, "standard");
    expect(t.startBracketIndex).toBe(2);
    expect(t.taxMinor).toBe(E("156502.50"));
  });
  it("1,200,000 = 400,000×22.5% + 800,000×25% = 290,000; 1,200,010 = 1,200,000×25% + 10×27.5% = 300,002.75", () => {
    expect(annualIncomeTax(E(1220000), TAX, "standard").taxMinor).toBe(E(290000));
    const t = annualIncomeTax(E(1220010), TAX, "standard");
    expect(t.startBracketIndex).toBe(5);
    expect(t.taxMinor).toBe(E("300002.75"));
  });
  it("the disabled-status exemption (30,000) replaces the personal one", () => {
    expect(annualIncomeTax(E(70000), TAX, "disabled").taxMinor).toBe(E(0));
    expect(annualIncomeTax(E(70000), TAX, "standard").taxMinor).toBe(E(1000)); // 10,000 × 10%
  });
  it("an exempt employee has nothing withheld whatever the income", () => {
    expect(monthlyIncomeTax(E(100000), TAX, "exempt").monthlyTaxMinor).toBe(E(0));
  });
  it("monthly withholding is annual / 12 rounded half-up once: 1,000 annual → 83.33", () => {
    // 5,000 monthly taxable → 60,000 − 20,000 = 40,000 → 0. 5,834 → 70,008 − 20,000 = 50,008 → 50,000 base
    // → 10,000 × 10% = 1,000 → 83.333… → 83.33
    expect(monthlyIncomeTax(E(5834), TAX, "standard").monthlyTaxMinor).toBe(E("83.33"));
  });
});

describe("social insurance floor and ceiling (2026: 2,700 / 16,700)", () => {
  const si = RULES_2026.socialInsurance;
  it("below the floor contributes on the floor: 2,700 × 11% = 297; × 18.75% = 506.25", () => {
    const r = socialInsurance(E(2000), si);
    expect(r.clamped).toBe("floor");
    expect(r.employeeMinor).toBe(E(297));
    expect(r.employerMinor).toBe(E("506.25"));
  });
  it("above the ceiling contributes on the ceiling: 16,700 × 11% = 1,837; × 18.75% = 3,131.25", () => {
    const r = socialInsurance(E(20000), si);
    expect(r.clamped).toBe("ceiling");
    expect(r.employeeMinor).toBe(E(1837));
    expect(r.employerMinor).toBe(E("3131.25"));
  });
  it("exactly at the ceiling is not clamped", () => {
    expect(socialInsurance(E(16700), si).clamped).toBeNull();
  });
  it("a declared insured wage is used instead of the derived one", () => {
    const r = pay({ insuredWageMinor: E(5000) });
    expect(r.totals.siBaseMinor).toBe(E(5000));
    expect(r.totals.siEmployeeMinor).toBe(E(550));
  });
  it("an employee not enrolled pays none and the employer none", () => {
    const r = pay({ siEnrolled: false });
    expect(r.totals.siEmployeeMinor + r.totals.siEmployerMinor).toBe(E(0));
  });
});

describe("effective dating — the rules in force on the date govern", () => {
  it("the 2024 tax switch took effect 1 March: February uses the 15,000 exemption, March 20,000", () => {
    expect(selectRuleSet(ROWS, "EG", "2024-02-29").incomeTax.personalExemptionAnnualMinor).toBe(E(15000));
    expect(selectRuleSet(ROWS, "EG", "2024-03-31").incomeTax.personalExemptionAnnualMinor).toBe(E(20000));
  });
  it("the SI ceiling moves each January", () => {
    expect(selectRuleSet(ROWS, "EG", "2025-12-31").socialInsurance.maxInsurableMinor).toBe(E(14500));
    expect(selectRuleSet(ROWS, "EG", "2026-01-31").socialInsurance.maxInsurableMinor).toBe(E(16700));
  });
  it("a higher revision for the same date wins (an accountant's correction)", () => {
    const fixed = [...ROWS, row("working_time", "2020-01-01", { hoursPerDay: 7, hoursPerWeek: 42, monthDaysDivisor: 30 }, "", 2)];
    expect(selectRuleSet(fixed, "EG", "2026-01-31").workingTime.hoursPerDay).toBe(7);
  });
  it("a date before the pack's coverage is REFUSED, not computed with nothing", () => {
    expect(() => selectRuleSet(ROWS, "EG", "2023-12-31")).toThrow(/has no (social_insurance|income_tax) rules in force on 2023-12-31/);
  });
  it("a malformed row is refused, naming it", () => {
    const bad = [...ROWS, row("social_insurance", "2026-06-01", { employeeRatePpm: 0.11, employerRatePpm: 187500, minInsurableMinor: "1", maxInsurableMinor: "2", employeeShareTaxDeductible: true })];
    expect(() => selectRuleSet(bad, "EG", "2026-06-30")).toThrow(/employeeRatePpm must be an integer/);
  });
});

describe("overtime, absence and lateness — EGP 6,000/month → 25.00 an hour (6,000 / 30 / 8)", () => {
  const q = (s: string) => parseQuantityMilli(s);
  const r = pay({
    baseMinor: E(6000),
    inputs: [
      { kind: "overtime_day", quantityMilli: q("10") },     // 10 × 25 × 1.35 = 337.50
      { kind: "overtime_night", quantityMilli: q("3") },    //  3 × 25 × 1.70 = 127.50
      { kind: "rest_day_hours", quantityMilli: q("8") },    //  8 × 25 × 1.00 = 200.00
      { kind: "holiday_hours", quantityMilli: q("8") },     //  8 × 25 × 2.00 = 400.00
      { kind: "absence_days", quantityMilli: q("2") },      //  2 × 200        = −400.00
      { kind: "lateness_minutes", quantityMilli: q("90") }, //  1.5 × 25       = −37.50
    ],
  });
  const item = (code: string) => r.items.find((i) => i.code === code)?.amountMinor;
  it("each premium is the hourly rate × hours × its multiplier", () => {
    expect(item("overtime_day")).toBe(E("337.50"));
    expect(item("overtime_night")).toBe(E("127.50"));
    expect(item("rest_day_hours")).toBe(E(200));
    expect(item("holiday_hours")).toBe(E(400));
  });
  it("absence and lateness reduce gross by the day and minute rate", () => {
    expect(item("absence_days")).toBe(-E(400));
    expect(item("lateness_minutes")).toBe(-E("37.50"));
    expect(r.totals.grossMinor).toBe(E("6627.50"));
  });
  it("the hourly rate is never rounded first: 10,000.01 × 7 h × 1.35 / 240 = 393.75, not 393.78", () => {
    const x = pay({ baseMinor: E("10000.01"), inputs: [{ kind: "overtime_day", quantityMilli: q("7") }] });
    // exact: 1,000,001 × 7 × 1.35 / 240 = 39,375.04 piasters → 39,375. Rounding the hourly
    // rate first (41.67) would give 41.67 × 7 × 1.35 = 393.78.
    expect(x.items.find((i) => i.code === "overtime_day")?.amountMinor).toBe(BigInt(39375));
  });
  it("daily and hourly workers are paid for the quantity worked", () => {
    const d = pay({ payType: "daily", baseMinor: E(300), inputs: [{ kind: "worked_days", quantityMilli: q("22") }] });
    expect(d.totals.grossMinor).toBe(E(6600));
    const h = pay({ payType: "hourly", baseMinor: E(40), inputs: [{ kind: "worked_hours", quantityMilli: q("160.5") }] });
    expect(h.totals.grossMinor).toBe(E(6420));
  });
  it("an input that does not apply to the pay type is refused, not ignored", () => {
    expect(() => pay({ payType: "daily", baseMinor: E(300), inputs: [{ kind: "absence_days", quantityMilli: q("1") }] }))
      .toThrow(/absence_days applies to monthly/);
  });
  it("quantities take at most three decimals and no float spelling", () => {
    expect(parseQuantityMilli("2.5")).toBe(BigInt(2500));
    expect(() => parseQuantityMilli("2.5001")).toThrow();
    expect(() => parseQuantityMilli("1e2")).toThrow();
  });
});

describe("penalties are capped by the rule set", () => {
  it("5 days of a 6,000 salary is 1,000: 1,000 is accepted, 1,000.01 refused", () => {
    expect(pay({ baseMinor: E(6000), inputs: [{ kind: "penalty", amountMinor: E(1000) }] }).totals.grossMinor).toBe(E(5000));
    expect(() => pay({ baseMinor: E(6000), inputs: [{ kind: "penalty", amountMinor: E("1000.01") }] }))
      .toThrow(/exceed the EG limit of 5 days' wage/);
  });
});

describe("advances and loans are auto-deducted within the limits", () => {
  it("the instalment is capped at 10% of gross and the rest stays outstanding", () => {
    const r = pay({ loans: [{ loanId: "7", kind: "loan", instalmentMinor: E(1500), remainingMinor: E(5000) }] });
    expect(r.totals.loanMinor).toBe(E(1000));
    expect(r.warnings.join(" ")).toMatch(/reduced to 100000/);
    expect(r.totals.netMinor).toBe(E("7302.50"));
  });
  it("never more than what remains", () => {
    const r = pay({ loans: [{ loanId: "8", kind: "advance", instalmentMinor: E(500), remainingMinor: E(300) }] });
    expect(r.totals.loanMinor).toBe(E(300));
    expect(r.items.find((i) => i.loanId === "8")?.code).toBe("advance");
  });
});

describe("partial months, and the period helper", () => {
  it("a joiner on 16 January is paid 16/30 of the salary: 10,000 × 16 / 30 = 5,333.33", () => {
    const r = pay({ hireDate: "2026-01-16" });
    expect(r.daysEmployed).toBe(16);
    expect(r.items.find((i) => i.code === "base_pay")?.amountMinor).toBe(E("5333.33"));
  });
  it("a full 31-day month is the salary, not 31/30 of it", () => {
    expect(pay({}).items.find((i) => i.code === "base_pay")?.amountMinor).toBe(E(10000));
  });
  it("an employee not employed in the period is refused", () => {
    expect(() => pay({ hireDate: "2026-02-01" })).toThrow(/not employed/);
  });
  it("periodBounds knows month lengths and leap years", () => {
    expect(periodBounds("2028-02")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(periodBounds("2026-04").end).toBe("2026-04-30");
    expect(() => periodBounds("2026-13")).toThrow();
  });
});

describe("net pay can never go negative", () => {
  it("deductions larger than the pay are refused", () => {
    expect(() => pay({ baseMinor: E(3000), inputs: [{ kind: "deduction", amountMinor: E(3000) }] })).toThrow(/net pay would be negative/);
  });
});

describe("F-069: an employee with no pay is included at zero net and flagged, not a run-stopper", () => {
  // Why: the SI floor (2,700 × 11% = 297.00) exceeds a zero-hours daily worker's pay, and a
  // throw here aborts the whole run — one person with no hours blocks everyone's salary.
  // Decision (default): deduct only what the pay allows, net zero, warn for the accountant.
  it("a daily worker with no days worked: gross 0, net 0, SI share not deducted, flagged", () => {
    const r = pay({ payType: "daily", baseMinor: E(300) });
    expect(r.totals.grossMinor).toBe(BigInt(0));
    expect(r.totals.netMinor).toBe(BigInt(0));
    expect(r.totals.siEmployeeMinor).toBe(BigInt(0));
    expect(r.warnings.join(" ")).toMatch(/exceed the pay/);
  });
  it("a near-zero gross deducts SI only up to the pay: 100.00 worked, 297.00 due → 100.00 deducted", () => {
    const r = pay({ payType: "hourly", baseMinor: E(25), inputs: [{ kind: "worked_hours", quantityMilli: parseQuantityMilli("4") }] });
    expect(r.totals.grossMinor).toBe(E(100));
    expect(r.totals.siEmployeeMinor).toBe(E(100));
    expect(r.totals.netMinor).toBe(BigInt(0));
    // 297.00 SI + 0.05 martyrs' fund due; 100.00 deducted (SI first), 197.05 flagged.
    expect(r.warnings.join(" ")).toMatch(/29705 exceed .* 10000 deducted, 19705 not deducted/);
  });
  it("a voluntary deduction larger than the pay left after statutory ones is still refused", () => {
    expect(() => pay({ payType: "daily", baseMinor: E(300), inputs: [{ kind: "deduction", amountMinor: E(1) }] }))
      .toThrow(/net pay would be negative/);
  });
});
