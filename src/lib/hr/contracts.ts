/** Contract checks under Labour Law 14 of 2025, every limit from the dated rules. */
import type { HrRules } from "./rules";
import { addDays, addMonths } from "../time";

export type ContractKind = "permanent" | "fixed_term" | "part_time" | "remote" | "flexible" | "job_sharing";
export const CONTRACT_KINDS: readonly ContractKind[] = ["permanent", "fixed_term", "part_time", "remote", "flexible", "job_sharing"];

export interface ContractDraft {
  kind: ContractKind;
  startsOn: string;
  endsOn: string | null;
  probationEndsOn: string | null;
  fixedTermReason: string;
  weeklyHours: number;
  jobId: number | null;
}

export interface PriorContract { startsOn: string; probationEndsOn: string | null; jobId: number | null }

export function contractProblems(r: HrRules, c: ContractDraft, prior: readonly PriorContract[]): string[] {
  const out: string[] = [];
  if (c.endsOn && c.endsOn < c.startsOn) out.push("ends_before_start");
  if (c.kind === "fixed_term") {
    if (!c.endsOn) out.push("fixed_term_needs_end");
    if (c.fixedTermReason.trim().length < 3) out.push("fixed_term_needs_reason");
  }
  if (c.probationEndsOn) {
    if (c.probationEndsOn < c.startsOn) out.push("probation_before_start");
    // Probation ends on the day before the same date N months later.
    else if (c.probationEndsOn > addDays(addMonths(c.startsOn, r.probationMaxMonths), -1)) out.push("probation_too_long");
    if (prior.some((p) => p.probationEndsOn && p.jobId === c.jobId)) out.push("probation_once_per_job");
  }
  if (c.weeklyHours > r.maxHoursWeek) out.push("hours_over_weekly_cap");
  return out;
}

export type AlertKind = "probation_ending" | "contract_ending" | "document_expiring" | "raise_due";
export interface ContractAlert { kind: AlertKind; on: string }

export function contractAlerts(c: { startsOn: string; endsOn: string | null; probationEndsOn: string | null }, today: string): ContractAlert[] {
  const out: ContractAlert[] = [];
  if (c.probationEndsOn && c.probationEndsOn >= today && c.probationEndsOn <= addDays(today, 14)) out.push({ kind: "probation_ending", on: c.probationEndsOn });
  if (c.endsOn && c.endsOn >= today && c.endsOn <= addDays(today, 30)) out.push({ kind: "contract_ending", on: c.endsOn });
  // A yearly raise is due on each anniversary of the contract.
  const yearsIn = +today.slice(0, 4) - +c.startsOn.slice(0, 4);
  if (yearsIn >= 1) {
    const anniv = addMonths(c.startsOn, 12 * yearsIn);
    if (anniv >= today && anniv <= addDays(today, 30)) out.push({ kind: "raise_due", on: anniv });
  }
  return out;
}
