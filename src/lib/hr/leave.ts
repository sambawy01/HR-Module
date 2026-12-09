/**
 * Annual leave under Labour Law 14 of 2025, with every figure from the dated rules:
 * first year 15 days, then 21, 30 after 10 years' service or at age 50, 45 for a
 * person with a disability. It builds up monthly (entitlement ÷ 12).
 * Emergency (casual) leave is taken from the annual balance, at most 7 days a year.
 */
import type { HrRules } from "./rules";
import { addDays, wholeYears, weekday } from "../time";

export interface LeavePerson { hireDate: string; birthDate: string | null; disabled: boolean }

export function annualEntitlement(r: HrRules, p: LeavePerson, asOf: string): number {
  if (p.disabled) return r.annualLeaveDisabled;
  const service = wholeYears(p.hireDate, asOf);
  const age = p.birthDate ? wholeYears(p.birthDate, asOf) : 0;
  if (service >= r.annualLeaveSeniorYrs || age >= r.annualLeaveSeniorAge) return r.annualLeaveSenior;
  return service >= 1 ? r.annualLeaveYr2 : r.annualLeaveYr1;
}

/** One month's accrual, to two decimals (21 → 1.75). */
export function monthlyAccrual(entitlement: number): number {
  return Math.round((entitlement / 12) * 100) / 100;
}

/** Working days in [from, to]: weekly rest days and public holidays are not counted. */
export function leaveDays(from: string, to: string, restWeekdays: readonly number[], holidays: ReadonlySet<string>): number {
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (!restWeekdays.includes(weekday(d)) && !holidays.has(d)) n++;
  return n;
}

export interface LeaveCheckInput {
  code: string;
  usesAnnual: boolean;
  maxDaysYear: number | null;
  days: number;
  annualBalance: number;
  takenThisYearOfType: number;
}

/** Why a request cannot be made, or null. Sick and unpaid leave have no balance check here. */
export function leaveRefusal(i: LeaveCheckInput): string | null {
  if (!(i.days > 0)) return "no_working_days";
  if (i.maxDaysYear !== null && i.takenThisYearOfType + i.days > i.maxDaysYear) return "over_yearly_limit";
  if (i.usesAnnual && i.days > i.annualBalance + 1e-9) return "insufficient_balance";
  return null;
}
