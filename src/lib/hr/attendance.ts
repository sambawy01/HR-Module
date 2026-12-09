/**
 * One person's day, computed from their shift, their punches, approved leave and
 * public holidays. Pure: the database layer loads the inputs and stores the result.
 *
 * Rules (all figures from the dated HR rules):
 *  - Punches within 2 minutes of the one before are a double tap and ignored.
 *  - Punches pair up in order: in, out, in, out. An explicit "in" while already in
 *    is ignored; an explicit "out" while out moves the last pair's end.
 *  - One continuous pair has the shift's break taken off. Several pairs: the gaps
 *    between them were the break.
 *  - Late: arrival after shift start + grace counts in full from the shift start.
 *  - Early leave: last out before shift end.
 *  - Overtime: minutes worked outside the shift, never more than (worked − scheduled),
 *    and only when at least the minimum; split into night and day by the night window.
 *  - Work on a rest day (no shift) or a public holiday is reported as its own kind.
 */
import type { HrRules } from "./rules";
import { localTime, minutesBetween } from "../time";

export type Direction = "in" | "out" | "auto";
export type DayStatus = "present" | "absent" | "leave" | "holiday" | "rest" | "incomplete" | "upcoming";

export interface ShiftIn { id?: number | null; startsAt: Date; endsAt: Date; breakMinutes: number }
export interface PunchIn { at: Date; direction: Direction }
export interface LeaveIn { code: string; paid: boolean }

export interface DayInput {
  day: string;
  tz: string;
  shift: ShiftIn | null;
  punches: readonly PunchIn[];
  leave: LeaveIn | null;
  holiday: boolean;
  now: Date;
  rules: Pick<HrRules, "graceMinutes" | "overtimeMinMinutes" | "nightStarts" | "nightEnds">;
}

export interface DayResult {
  status: DayStatus;
  shiftId: number | null;
  firstIn: Date | null;
  lastOut: Date | null;
  scheduledMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeDayMinutes: number;
  overtimeNightMinutes: number;
  restDayMinutes: number;
  holidayMinutes: number;
  leaveCode: string | null;
}

const DOUBLE_TAP_MS = 2 * 60_000;

export interface Pair { start: Date; end: Date | null }

export function pairPunches(punches: readonly PunchIn[]): Pair[] {
  const sorted = [...punches].sort((a, b) => a.at.getTime() - b.at.getTime());
  const kept: PunchIn[] = [];
  for (const p of sorted) {
    const prev = kept[kept.length - 1];
    if (prev && p.at.getTime() - prev.at.getTime() < DOUBLE_TAP_MS) continue;
    kept.push(p);
  }
  const pairs: Pair[] = [];
  let open: Pair | null = null;
  for (const p of kept) {
    const isIn = p.direction === "in" || (p.direction === "auto" && !open);
    if (isIn) {
      if (!open) { open = { start: p.at, end: null }; pairs.push(open); }
    } else if (open) {
      open.end = p.at; open = null;
    } else if (pairs.length) {
      pairs[pairs.length - 1].end = p.at;
    }
  }
  return pairs;
}

function inNight(t: string, starts: string, ends: string): boolean {
  return starts <= ends ? t >= starts && t < ends : t >= starts || t < ends;
}

/** Minutes of [a, b) outside [s, e), each tagged night or day by the local clock. */
function outsideMinutes(a: Date, b: Date, shift: ShiftIn | null, tz: string, nStart: string, nEnd: string) {
  let day = 0, night = 0;
  for (let t = a.getTime(); t < b.getTime(); t += 60_000) {
    if (shift && t >= shift.startsAt.getTime() && t < shift.endsAt.getTime()) continue;
    if (inNight(localTime(new Date(t), tz), nStart, nEnd)) night++; else day++;
  }
  return { day, night };
}

export function computeDay(input: DayInput): DayResult {
  const { shift, rules, tz } = input;
  const pairs = pairPunches(input.punches);
  const closed = pairs.filter((p): p is { start: Date; end: Date } => p.end !== null);
  const firstIn = pairs[0]?.start ?? null;
  const lastOut = closed.length ? closed[closed.length - 1].end : null;
  const open = pairs.some((p) => p.end === null);

  let worked = closed.reduce((s, p) => s + Math.max(0, minutesBetween(p.start, p.end)), 0);
  if (shift && closed.length === 1 && worked > shift.breakMinutes * 2) worked -= shift.breakMinutes;

  const scheduled = shift ? Math.max(0, minutesBetween(shift.startsAt, shift.endsAt) - shift.breakMinutes) : 0;
  const base: DayResult = {
    status: "present", shiftId: shift?.id ?? null, firstIn, lastOut, scheduledMinutes: scheduled,
    workedMinutes: worked, lateMinutes: 0, earlyLeaveMinutes: 0, overtimeDayMinutes: 0,
    overtimeNightMinutes: 0, restDayMinutes: 0, holidayMinutes: 0, leaveCode: input.leave?.code ?? null,
  };

  const dayOver = shift ? input.now >= shift.endsAt : true;
  if (pairs.length === 0) {
    if (input.leave) return { ...base, status: "leave" };
    if (input.holiday) return { ...base, status: "holiday" };
    if (!shift) return { ...base, status: "rest" };
    return { ...base, status: dayOver ? "absent" : "upcoming" };
  }
  if (open && input.now.getTime() - pairs[pairs.length - 1].start.getTime() < 16 * 3600_000 && !dayOver) {
    // Still clocked in during the shift: not finished yet.
    return { ...base, status: "upcoming" };
  }
  const status: DayStatus = open ? "incomplete" : "present";

  if (input.holiday && !shift) return { ...base, status, holidayMinutes: worked };
  if (!shift) return { ...base, status, restDayMinutes: worked };
  if (input.holiday) return { ...base, status, holidayMinutes: worked };

  const lateBy = firstIn ? minutesBetween(shift.startsAt, firstIn) : 0;
  const late = lateBy > rules.graceMinutes ? lateBy : 0;
  const early = lastOut && !open ? Math.max(0, minutesBetween(lastOut, shift.endsAt)) : 0;

  let otDay = 0, otNight = 0;
  const extra = worked - scheduled;
  if (extra >= rules.overtimeMinMinutes) {
    let d = 0, n = 0;
    for (const p of closed) {
      const o = outsideMinutes(p.start, p.end, shift, tz, rules.nightStarts, rules.nightEnds);
      d += o.day; n += o.night;
    }
    const outside = d + n;
    const ot = Math.min(outside, extra);
    if (outside > 0 && ot >= rules.overtimeMinMinutes) {
      otNight = Math.round((ot * n) / outside);
      otDay = ot - otNight;
    }
  }
  return { ...base, status, lateMinutes: late, earlyLeaveMinutes: early, overtimeDayMinutes: otDay, overtimeNightMinutes: otNight };
}
