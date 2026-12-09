/**
 * The monthly payroll run:
 *   build inputs (from attendance)  →  calculate (payslips)  →  approve (a different person)  →  paid
 * The calculation is USALI-12's own calculator with the same EG rule pack, so the
 * payslips here and a run in USALI-12 give the same figures. Sending to USALI-12 is
 * optional (USALI_URL + USALI_KEY): it pushes the employee master, pay versions and
 * the approved inputs, and USALI-12 posts the journal.
 */
import { q, tx, ymd } from "../db";
import { computeEmployeePay, type CalcAllowance, type CalcLoan, type InputKind, type PayType, type TaxStatus } from "./payroll-calc";
import { selectRuleSet, type RuleRow } from "./payroll-rules";
import { inputsFromAttendance, toCalcInputs, type AttendanceDayRow } from "./inputs";
import { recomputeAttendance } from "../hr/store";
import { periodBounds } from "../time";

export const JURISDICTION = process.env.PAYROLL_JURISDICTION ?? "EG";
const ENABLED_CONTRIBUTIONS = (process.env.PAYROLL_CONTRIBUTIONS ?? "martyrs_fund").split(",").map((s) => s.trim()).filter(Boolean);

export async function loadRuleRows(): Promise<RuleRow[]> {
  const rows = await q<{ id: string; jurisdiction: string; kind: RuleRow["kind"]; component: string; effective_from: Date; revision: number; params: Record<string, unknown>; source: string; confidence: RuleRow["confidence"]; needs_confirmation: boolean }>(
    "SELECT * FROM payroll_rule_sets");
  return rows.map((r) => ({ id: String(r.id), jurisdiction: r.jurisdiction, kind: r.kind, component: r.component, effectiveFrom: ymd(r.effective_from),
    revision: r.revision, params: r.params, source: r.source, confidence: r.confidence, needsConfirmation: r.needs_confirmation }));
}

export interface PayContract { employeeId: number; contractId: number; payType: PayType; baseMinor: bigint; insuredWageMinor: bigint | null }

/** The contract in force on the period's last day, for everyone employed in the period. */
export async function contractsFor(period: string): Promise<PayContract[]> {
  const { from, to } = periodBounds(period);
  const rows = await q<{ employee_id: string; id: string; pay_type: PayType; base_pay_minor: string; insured_wage_minor: string | null }>(
    `SELECT DISTINCT ON (c.employee_id) c.employee_id, c.id, c.pay_type, c.base_pay_minor, c.insured_wage_minor
       FROM contracts c JOIN employees e ON e.id = c.employee_id
      WHERE c.starts_on <= $2 AND (c.ends_on IS NULL OR c.ends_on >= $1)
        AND e.hire_date <= $2 AND (e.termination_date IS NULL OR e.termination_date >= $1)
      ORDER BY c.employee_id, c.starts_on DESC`, [from, to]);
  return rows.map((r) => ({ employeeId: Number(r.employee_id), contractId: Number(r.id), payType: r.pay_type, baseMinor: BigInt(r.base_pay_minor),
    insuredWageMinor: r.insured_wage_minor === null ? null : BigInt(r.insured_wage_minor) }));
}

export async function ensurePeriod(period: string): Promise<void> {
  await q("INSERT INTO payroll_periods (period) VALUES ($1) ON CONFLICT DO NOTHING", [period]);
}

async function status(period: string): Promise<string | null> {
  return (await q<{ status: string }>("SELECT status FROM payroll_periods WHERE period = $1", [period]))[0]?.status ?? null;
}

/** Rebuild the attendance-derived inputs for the month. Manual inputs (bonus, penalty …) are kept. */
export async function buildInputs(period: string): Promise<{ employees: number; warnings: Record<number, string[]> }> {
  const st = await status(period);
  if (st !== "open" && st !== "calculated") throw new Error("period_locked");
  const { from, to } = periodBounds(period);
  const contracts = await contractsFor(period);
  await recomputeAttendance(contracts.map((c) => c.employeeId), from, to);
  const days = await q<{ employee_id: string; day: Date; status: AttendanceDayRow["status"]; worked_minutes: number; late_minutes: number; early_leave_minutes: number;
    overtime_day_minutes: number; overtime_night_minutes: number; rest_day_minutes: number; holiday_minutes: number; paid: boolean | null; waived: boolean }>(
    `SELECT a.*, t.paid FROM attendance_days a LEFT JOIN leave_types t ON t.code = a.leave_code WHERE a.day BETWEEN $1 AND $2`, [from, to]);
  const warnings: Record<number, string[]> = {};
  await tx(async (c) => {
    await c.query("DELETE FROM payroll_inputs WHERE period = $1 AND origin = 'attendance'", [period]);
    for (const k of contracts) {
      const mine = days.filter((d) => Number(d.employee_id) === k.employeeId).map((d) => ({
        day: ymd(d.day), status: d.status, workedMinutes: d.worked_minutes, lateMinutes: d.late_minutes, earlyLeaveMinutes: d.early_leave_minutes,
        overtimeDayMinutes: d.overtime_day_minutes, overtimeNightMinutes: d.overtime_night_minutes, restDayMinutes: d.rest_day_minutes,
        holidayMinutes: d.holiday_minutes, leavePaid: d.paid, waived: d.waived }));
      const built = inputsFromAttendance(k.payType, mine);
      if (built.warnings.length) warnings[k.employeeId] = built.warnings;
      for (const i of built.inputs) {
        await c.query(
          `INSERT INTO payroll_inputs (period, employee_id, kind, quantity, description, origin, source_ref) VALUES ($1,$2,$3,$4,$5,'attendance',$6)`,
          [period, k.employeeId, i.kind, i.quantity, i.description, `hr:${period}:${k.employeeId}:${i.kind}`]);
      }
    }
    await c.query("UPDATE payroll_periods SET built_at = now(), status = 'open' WHERE period = $1", [period]);
  });
  return { employees: contracts.length, warnings };
}

export interface CalcOutcome { calculated: number; errors: { employeeId: number; message: string }[] }

async function computeAll(period: string) {
  const { from, to } = periodBounds(period);
  const rules = selectRuleSet(await loadRuleRows(), JURISDICTION, to);
  const contracts = await contractsFor(period);
  const ids = contracts.map((c) => c.employeeId);
  const [emps, allowances, inputs, loans] = await Promise.all([
    q<{ id: string; hire_date: Date; termination_date: Date | null; disabled: boolean; tax_exempt: boolean; si_enrolled: boolean }>(
      "SELECT id, hire_date, termination_date, disabled, tax_exempt, si_enrolled FROM employees WHERE id = ANY($1)", [ids]),
    q<{ contract_id: string; code: string; name: string; name_ar: string; amount_minor: string; taxable: boolean; insurable: boolean }>(
      "SELECT contract_id, code, name, name_ar, amount_minor, taxable, insurable FROM contract_allowances WHERE contract_id = ANY($1)", [contracts.map((c) => c.contractId)]),
    q<{ employee_id: string; kind: InputKind; quantity: string | null; amount_minor: string | null; description: string }>(
      "SELECT employee_id, kind, quantity, amount_minor, description FROM payroll_inputs WHERE period = $1", [period]),
    q<{ id: string; employee_id: string; kind: "advance" | "loan"; instalment_minor: string; remaining_minor: string }>(
      "SELECT id, employee_id, kind, instalment_minor, remaining_minor FROM loans WHERE remaining_minor > 0 AND first_period <= $1", [period]),
  ]);
  const results = [];
  const errors: CalcOutcome["errors"] = [];
  for (const k of contracts) {
    const e = emps.find((x) => Number(x.id) === k.employeeId)!;
    const taxStatus: TaxStatus = e.tax_exempt ? "exempt" : e.disabled ? "disabled" : "standard";
    try {
      const r = computeEmployeePay({
        periodStart: from, periodEnd: to, hireDate: ymd(e.hire_date), terminationDate: e.termination_date ? ymd(e.termination_date) : null,
        taxStatus, siEnrolled: e.si_enrolled, payType: k.payType, baseMinor: k.baseMinor, insuredWageMinor: k.insuredWageMinor,
        allowances: allowances.filter((a) => Number(a.contract_id) === k.contractId).map((a): CalcAllowance => ({
          code: a.code, nameEn: a.name, nameAr: a.name_ar || a.name, amountMinor: BigInt(a.amount_minor), taxable: a.taxable, insurable: a.insurable })),
        inputs: toCalcInputs(inputs.filter((i) => Number(i.employee_id) === k.employeeId).map((i) => ({
          kind: i.kind, quantity: i.quantity, amountMinor: i.amount_minor === null ? null : BigInt(i.amount_minor), description: i.description }))),
        loans: loans.filter((l) => Number(l.employee_id) === k.employeeId).map((l): CalcLoan => ({
          loanId: String(l.id), kind: l.kind, instalmentMinor: BigInt(l.instalment_minor), remainingMinor: BigInt(l.remaining_minor) })),
        rules, enabledContributions: ENABLED_CONTRIBUTIONS,
      });
      results.push({ k, r });
    } catch (err) {
      errors.push({ employeeId: k.employeeId, message: (err as Error).message });
    }
  }
  return { rules, results, errors };
}

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

export async function calculate(period: string, actorId: number): Promise<CalcOutcome> {
  const st = await status(period);
  if (st !== "open" && st !== "calculated") throw new Error("period_locked");
  const { rules, results, errors } = await computeAll(period);
  if (errors.length) return { calculated: 0, errors }; // all or nothing, naming who failed
  await tx(async (c) => {
    await c.query("DELETE FROM payslips WHERE period = $1", [period]);
    for (const { k, r } of results) {
      const t = r.totals;
      const deductions = t.grossMinor - t.netMinor;
      await c.query(
        `INSERT INTO payslips (period, employee_id, pay_type, gross_minor, deductions_minor, net_minor, employer_cost_minor, items, totals, warnings, rule_snapshot)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [period, k.employeeId, k.payType, t.grossMinor.toString(), deductions.toString(), t.netMinor.toString(),
          (t.grossMinor + t.siEmployerMinor + t.contribEmployerMinor).toString(), json(r.items), json(t), json(r.warnings), json(rules.used)]);
    }
    await c.query("UPDATE payroll_periods SET status = 'calculated', calculated_by = $2, calculated_at = now(), approved_by = NULL, approved_at = NULL WHERE period = $1", [period, actorId]);
  });
  return { calculated: results.length, errors: [] };
}

/** Approval by someone other than the calculator; refused if any figure moved since calculation. */
export async function approve(period: string, actorId: number): Promise<void> {
  const p = (await q<{ status: string; calculated_by: string | null }>("SELECT status, calculated_by FROM payroll_periods WHERE period = $1", [period]))[0];
  if (!p || p.status !== "calculated") throw new Error("not_calculated");
  if (Number(p.calculated_by) === actorId) throw new Error("same_person");
  const { results, errors } = await computeAll(period);
  if (errors.length) throw new Error("stale_calculation");
  const stored = await q<{ employee_id: string; net_minor: string; gross_minor: string }>("SELECT employee_id, net_minor, gross_minor FROM payslips WHERE period = $1", [period]);
  const same = stored.length === results.length && results.every(({ k, r }) => {
    const s = stored.find((x) => Number(x.employee_id) === k.employeeId);
    return s && BigInt(s.net_minor) === r.totals.netMinor && BigInt(s.gross_minor) === r.totals.grossMinor;
  });
  if (!same) throw new Error("stale_calculation");
  await tx(async (c) => {
    await c.query("UPDATE payroll_periods SET status = 'approved', approved_by = $2, approved_at = now() WHERE period = $1", [period, actorId]);
    await c.query("UPDATE payslips SET published = true WHERE period = $1", [period]);
  });
}

/** Marks the run paid and takes the recovered instalments off each loan. */
export async function markPaid(period: string): Promise<void> {
  await tx(async (c) => {
    const r = await c.query("UPDATE payroll_periods SET status = 'paid', paid_at = now() WHERE period = $1 AND status = 'approved'", [period]);
    if (!r.rowCount) throw new Error("not_approved");
    const slips = await c.query<{ items: { loanId: string | null; amountMinor: string }[] }>("SELECT items FROM payslips WHERE period = $1", [period]);
    for (const s of slips.rows) for (const it of s.items) if (it.loanId) {
      await c.query("UPDATE loans SET remaining_minor = GREATEST(0, remaining_minor - $2) WHERE id = $1", [it.loanId, it.amountMinor]);
    }
  });
}

/* ------------------------------------------------------------------ USALI-12 */

export function usaliConfigured(): boolean {
  return !!(process.env.USALI_URL && process.env.USALI_KEY);
}

async function usali(path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const res = await fetch(new URL(path, process.env.USALI_URL).toString(), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.USALI_KEY}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  let j: Record<string, unknown> | null = null;
  try { j = await res.json(); } catch { /* non-JSON answer */ }
  return { status: res.status, json: j };
}

/**
 * Pushes an approved month to USALI-12's payroll: each employee (with pay), then the
 * inputs, per site cost centre. Re-sending is safe: employees upsert, inputs replay
 * on their source reference. The key is only ever in the Authorization header.
 */
export async function sendToUsali(period: string): Promise<{ sent: number; failures: string[] }> {
  if (!usaliConfigured()) throw new Error("usali_not_configured");
  const p = (await q<{ status: string }>("SELECT status FROM payroll_periods WHERE period = $1", [period]))[0];
  if (!p || (p.status !== "approved" && p.status !== "paid")) throw new Error("not_approved");
  const contracts = await contractsFor(period);
  const emps = await q<{ id: string; code: string; name: string; name_ar: string; national_id: string | null; hire_date: Date; termination_date: Date | null;
    dept: string | null; job: string | null; payout_method: string; bank_name: string; bank_account: string; wallet_number: string; si_enrolled: boolean;
    si_number: string; tax_exempt: boolean; disabled: boolean; cc: string | null; exp: string | null; emp_cost: string | null; mgr: string | null }>(
    `SELECT e.*, d.name AS dept, j.title AS job, s.usali_cost_centre AS cc, d.usali_expense_account AS exp, d.usali_employer_cost_account AS emp_cost, m.code AS mgr
       FROM employees e JOIN sites s ON s.id = e.site_id LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN jobs j ON j.id = e.job_id LEFT JOIN employees m ON m.id = e.manager_id WHERE e.id = ANY($1)`, [contracts.map((c) => c.employeeId)]);
  const inputs = await q<{ id: string; employee_id: string; kind: string; quantity: string | null; amount_minor: string | null; description: string; source_ref: string }>(
    "SELECT * FROM payroll_inputs WHERE period = $1", [period]);
  const failures: string[] = [];
  let sent = 0;
  for (const k of contracts) {
    const e = emps.find((x) => Number(x.id) === k.employeeId)!;
    if (!e.cc) { failures.push(`${e.code}: site has no USALI-12 cost centre`); continue; }
    const cc = encodeURIComponent(e.cc);
    const emp = await usali(`/properties/${cc}/payroll/employees`, {
      code: e.code, name: e.name, nameAr: e.name_ar, nationalId: e.national_id ?? "", hireDate: ymd(e.hire_date),
      terminationDate: e.termination_date ? ymd(e.termination_date) : null, department: e.dept ?? "", position: e.job ?? "", reportsToCode: e.mgr ?? "",
      expenseAccount: e.exp ?? undefined, employerCostAccount: e.emp_cost ?? undefined, payoutMethod: e.payout_method, bankName: e.bank_name,
      bankAccount: e.bank_account, walletNumber: e.wallet_number, siEnrolled: e.si_enrolled, siNumber: e.si_number,
      taxStatus: e.tax_exempt ? "exempt" : e.disabled ? "disabled" : "standard", externalRef: `hr:${e.id}`,
      pay: { payType: k.payType, basePayMinor: k.baseMinor.toString(), insuredWageMinor: k.insuredWageMinor?.toString() ?? null },
    });
    if (emp.status >= 300) { failures.push(`${e.code}: employee ${emp.status} ${String(emp.json?.code ?? "")}`); continue; }
    const mine = inputs.filter((i) => Number(i.employee_id) === k.employeeId);
    if (mine.length) {
      const r = await usali(`/properties/${cc}/payroll/inputs`, {
        period, source: "timesheet",
        inputs: mine.map((i) => ({ employeeCode: e.code, kind: i.kind, quantity: i.quantity ?? undefined,
          amountMinor: i.amount_minor ?? undefined, description: i.description, sourceRef: i.source_ref, replace: true })),
      });
      if (r.status >= 300) { failures.push(`${e.code}: inputs ${r.status} ${String(r.json?.code ?? "")}`); await q("UPDATE payroll_inputs SET send_error = $2 WHERE period = $1 AND employee_id = $3", [period, `${r.status}`, k.employeeId]); continue; }
      await q("UPDATE payroll_inputs SET sent_at = now(), send_error = NULL WHERE period = $1 AND employee_id = $2", [period, k.employeeId]);
    }
    sent++;
  }
  if (!failures.length) await q("UPDATE payroll_periods SET usali_sent_at = now() WHERE period = $1", [period]);
  return { sent, failures };
}
