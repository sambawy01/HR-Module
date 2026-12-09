/**
 * A month of attendance → payroll inputs (the kinds USALI-12's calculator reads).
 *
 *  monthly-paid: absence_days = unexcused absences + unpaid-leave days (waived days excluded)
 *  daily-paid:   worked_days  = days present + paid leave + paid holidays
 *  hourly-paid:  worked_hours = hours worked
 *  everyone:     lateness_minutes (late + early leave, not waived), overtime day/night hours,
 *                rest_day_hours, holiday_hours.
 * An "incomplete" day (forgot to clock out) counts as present with no overtime: it is
 * a manager's job to fix it before the run, and the run warns about it.
 */
import type { CalcInput, InputKind, PayType } from "./payroll-calc";
import { parseQuantityMilli } from "./payroll-calc";

export interface AttendanceDayRow {
  day: string;
  status: "present" | "absent" | "leave" | "holiday" | "rest" | "incomplete" | "upcoming";
  workedMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeDayMinutes: number;
  overtimeNightMinutes: number;
  restDayMinutes: number;
  holidayMinutes: number;
  leavePaid: boolean | null;
  waived: boolean;
}

export interface BuiltInput { kind: InputKind; quantity: string; description: string }

const hours = (min: number) => (Math.round((min / 60) * 1000) / 1000).toFixed(3);

export function inputsFromAttendance(payType: PayType, days: readonly AttendanceDayRow[]): { inputs: BuiltInput[]; warnings: string[] } {
  const warnings: string[] = [];
  let absent = 0, unpaid = 0, paidDays = 0, workedMin = 0, lateMin = 0, otDay = 0, otNight = 0, rest = 0, hol = 0, incomplete = 0;
  for (const d of days) {
    if (d.status === "incomplete") incomplete++;
    if (d.status === "absent" && !d.waived) absent++;
    if (d.status === "leave" && d.leavePaid === false && !d.waived) unpaid++;
    if (d.status === "present" || d.status === "incomplete" || (d.status === "leave" && d.leavePaid) || d.status === "holiday") paidDays++;
    workedMin += d.workedMinutes;
    if (!d.waived) lateMin += d.lateMinutes + d.earlyLeaveMinutes;
    if (d.status === "present") { otDay += d.overtimeDayMinutes; otNight += d.overtimeNightMinutes; }
    rest += d.restDayMinutes;
    hol += d.holidayMinutes;
  }
  if (incomplete) warnings.push(`${incomplete} day(s) with a missing check-out`);
  const out: BuiltInput[] = [];
  const add = (kind: InputKind, q: string, description: string) => { if (parseQuantityMilli(q) > BigInt(0)) out.push({ kind, quantity: q, description }); };
  if (payType === "monthly") add("absence_days", String(absent + unpaid), `${absent} absent, ${unpaid} unpaid leave`);
  if (payType === "daily") add("worked_days", String(paidDays), "days paid");
  if (payType === "hourly") add("worked_hours", hours(workedMin), "hours worked");
  add("lateness_minutes", String(lateMin), "late arrival and early leave");
  add("overtime_day", hours(otDay), "day overtime");
  add("overtime_night", hours(otNight), "night overtime");
  add("rest_day_hours", hours(rest), "work on rest days");
  add("holiday_hours", hours(hol), "work on public holidays");
  return { inputs: out, warnings };
}

export function toCalcInputs(rows: readonly { kind: InputKind; quantity: string | null; amountMinor: bigint | null; description: string }[]): CalcInput[] {
  return rows.map((r) => ({
    kind: r.kind,
    quantityMilli: r.quantity === null ? null : parseQuantityMilli(r.quantity),
    amountMinor: r.amountMinor,
    description: r.description,
  }));
}
