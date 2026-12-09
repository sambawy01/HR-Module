import { describe, expect, it } from "vitest";
import { addMonths, localDay, localTime, periodBounds, wholeYears, zonedToUtc } from "@/lib/time";
import { distanceMetres } from "@/lib/hr/geo";
import { computeDay, pairPunches } from "@/lib/hr/attendance";
import { DEFAULT_RULES } from "@/lib/hr/rules";
import { annualEntitlement, leaveDays, leaveRefusal, monthlyAccrual } from "@/lib/hr/leave";
import { contractAlerts, contractProblems } from "@/lib/hr/contracts";
import { judgePhonePunch, type SitePolicy } from "@/lib/hr/punch";
import { parseAttLog } from "@/lib/hr/adms";
import { competencyScore, objectiveProgress, objectivesScore, overall, surveyResults, validAnswers } from "@/lib/hr/performance";
import { consistentSamples, euclidean, isDescriptor } from "@/lib/hr/face";
import { inputsFromAttendance } from "@/lib/payroll/inputs";

const tz = "Africa/Cairo";
const at = (day: string, t: string) => zonedToUtc(day, t, tz);

describe("time", () => {
  it("converts Cairo wall time to UTC in winter (+2) and summer (+3)", () => {
    expect(at("2026-01-15", "09:00").toISOString()).toBe("2026-01-15T07:00:00.000Z");
    expect(at("2026-07-15", "09:00").toISOString()).toBe("2026-07-15T06:00:00.000Z");
    expect(localDay(new Date("2026-07-15T22:30:00Z"), tz)).toBe("2026-07-16");
    expect(localTime(at("2026-07-15", "09:00"), tz)).toBe("09:00");
  });
  it("counts months and years", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(wholeYears("2016-03-10", "2026-03-09")).toBe(9);
    expect(wholeYears("2016-03-10", "2026-03-10")).toBe(10);
    expect(periodBounds("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
});

describe("geofence distance", () => {
  it("measures a known distance (Luxor Temple → Karnak ≈ 2.7 km)", () => {
    const d = distanceMetres(25.6995, 32.639, 25.7188, 32.6573);
    expect(d).toBeGreaterThan(2700);
    expect(d).toBeLessThan(2900);
  });
});

describe("attendance day", () => {
  const day = "2026-03-10";
  const shift = { id: 1, startsAt: at(day, "09:00"), endsAt: at(day, "17:00"), breakMinutes: 60 };
  const base = { day, tz, shift, leave: null, holiday: false, now: at("2026-03-11", "09:00"), rules: DEFAULT_RULES };
  const p = (t: string, direction: "in" | "out" | "auto" = "auto") => ({ at: at(day, t), direction });

  it("on time, full day, break deducted", () => {
    const r = computeDay({ ...base, punches: [p("08:58"), p("17:02")] });
    expect(r.status).toBe("present");
    expect(r.workedMinutes).toBe(424);
    expect(r.lateMinutes).toBe(0);
    expect(r.scheduledMinutes).toBe(420);
  });
  it("late beyond grace counts from shift start", () => {
    const r = computeDay({ ...base, punches: [p("09:25"), p("17:00")] });
    expect(r.lateMinutes).toBe(25);
  });
  it("within grace is not late", () => {
    expect(computeDay({ ...base, punches: [p("09:10"), p("17:00")] }).lateMinutes).toBe(0);
  });
  it("early leave", () => {
    expect(computeDay({ ...base, punches: [p("09:00"), p("16:15")] }).earlyLeaveMinutes).toBe(45);
  });
  it("overtime split into day and night by the night window (19:00)", () => {
    const r = computeDay({ ...base, punches: [p("09:00"), p("20:00")] });
    expect(r.overtimeDayMinutes).toBe(120);
    expect(r.overtimeNightMinutes).toBe(60);
  });
  it("overtime under the minimum is not counted", () => {
    const r = computeDay({ ...base, punches: [p("09:00"), p("17:20")] });
    expect(r.overtimeDayMinutes + r.overtimeNightMinutes).toBe(0);
  });
  it("no punches on a past shift is absent; on leave is leave; no shift is rest", () => {
    expect(computeDay({ ...base, punches: [] }).status).toBe("absent");
    expect(computeDay({ ...base, punches: [], leave: { code: "annual", paid: true } }).status).toBe("leave");
    expect(computeDay({ ...base, shift: null, punches: [] }).status).toBe("rest");
  });
  it("work on a rest day is reported as rest-day minutes", () => {
    const r = computeDay({ ...base, shift: null, punches: [p("10:00"), p("14:00")] });
    expect(r.restDayMinutes).toBe(240);
  });
  it("a missing check-out is incomplete", () => {
    expect(computeDay({ ...base, punches: [p("09:00")] }).status).toBe("incomplete");
  });
  it("double taps are ignored and explicit directions pair correctly", () => {
    const pairs = pairPunches([p("09:00", "in"), p("09:01", "in"), p("13:00", "out"), p("14:00", "in"), p("17:00", "out")]);
    expect(pairs).toHaveLength(2);
    const r = computeDay({ ...base, punches: [p("09:00", "in"), p("13:00", "out"), p("14:00", "in"), p("17:00", "out")] });
    expect(r.workedMinutes).toBe(420); // gaps are the break, nothing more deducted
  });
  it("a future shift with no punches is upcoming", () => {
    expect(computeDay({ ...base, punches: [], now: at(day, "08:00") }).status).toBe("upcoming");
  });
});

describe("leave", () => {
  const person = { hireDate: "2025-01-01", birthDate: "1995-05-05", disabled: false };
  it("tiers by service, age and disability", () => {
    expect(annualEntitlement(DEFAULT_RULES, person, "2025-06-01")).toBe(15);
    expect(annualEntitlement(DEFAULT_RULES, person, "2026-06-01")).toBe(21);
    expect(annualEntitlement(DEFAULT_RULES, { ...person, birthDate: "1970-01-01" }, "2026-06-01")).toBe(30);
    expect(annualEntitlement(DEFAULT_RULES, { ...person, hireDate: "2010-01-01" }, "2026-06-01")).toBe(30);
    expect(annualEntitlement(DEFAULT_RULES, { ...person, disabled: true }, "2025-06-01")).toBe(45);
    expect(monthlyAccrual(21)).toBe(1.75);
  });
  it("counts working days without Fridays and holidays", () => {
    // 2026-03-08 (Sun) … 2026-03-14 (Sat): Friday the 13th off, holiday on the 10th.
    expect(leaveDays("2026-03-08", "2026-03-14", [5], new Set(["2026-03-10"]))).toBe(5);
  });
  it("refuses over balance and over the yearly limit", () => {
    expect(leaveRefusal({ code: "annual", usesAnnual: true, maxDaysYear: null, days: 5, annualBalance: 4, takenThisYearOfType: 0 })).toBe("insufficient_balance");
    expect(leaveRefusal({ code: "emergency", usesAnnual: true, maxDaysYear: 7, days: 2, annualBalance: 10, takenThisYearOfType: 6 })).toBe("over_yearly_limit");
    expect(leaveRefusal({ code: "sick", usesAnnual: false, maxDaysYear: null, days: 3, annualBalance: 0, takenThisYearOfType: 0 })).toBeNull();
  });
});

describe("contracts", () => {
  const draft = { kind: "permanent" as const, startsOn: "2026-01-01", endsOn: null, probationEndsOn: "2026-03-31", fixedTermReason: "", weeklyHours: 48, jobId: 1 };
  it("accepts a 3-month probation and refuses a longer one", () => {
    expect(contractProblems(DEFAULT_RULES, draft, [])).toEqual([]);
    expect(contractProblems(DEFAULT_RULES, { ...draft, probationEndsOn: "2026-04-01" }, [])).toContain("probation_too_long");
  });
  it("probation only once per job; fixed term needs end and reason", () => {
    expect(contractProblems(DEFAULT_RULES, draft, [{ startsOn: "2025-01-01", probationEndsOn: "2025-03-31", jobId: 1 }])).toContain("probation_once_per_job");
    const ft = contractProblems(DEFAULT_RULES, { ...draft, kind: "fixed_term", probationEndsOn: null }, []);
    expect(ft).toEqual(["fixed_term_needs_end", "fixed_term_needs_reason"]);
  });
  it("raises alerts", () => {
    const a = contractAlerts({ startsOn: "2025-04-01", endsOn: "2026-04-20", probationEndsOn: null }, "2026-03-25");
    expect(a.map((x) => x.kind).sort()).toEqual(["contract_ending", "raise_due"]);
  });
});

describe("phone punch judgement", () => {
  const site: SitePolicy = { latitude: 30.0444, longitude: 31.2357, geofenceM: 150, outsideFence: "flag", allowPhone: true, requireSelfie: true, faceCheck: "flag" };
  const face = Array.from({ length: 128 }, (_, i) => Math.sin(i) / 10);
  const ctx = { fieldStaff: false, locationConsent: true, faceConsent: true, enrolled: face, faceThreshold: 0.5, maxAccuracyM: 100 };
  const near = { latitude: 30.0445, longitude: 31.2358, accuracyM: 15, hasSelfie: true, descriptor: face };
  it("accepts a good punch", () => {
    expect(judgePhonePunch(site, near, ctx).verdict).toBe("accepted");
  });
  it("flags outside the fence, or rejects when the site says so", () => {
    const far = { ...near, latitude: 30.06 };
    expect(judgePhonePunch(site, far, ctx).flags).toContain("outside_geofence");
    expect(judgePhonePunch({ ...site, outsideFence: "reject" }, far, ctx).verdict).toBe("rejected");
    expect(judgePhonePunch(site, far, { ...ctx, fieldStaff: true }).verdict).toBe("accepted");
  });
  it("flags a face that does not match", () => {
    const other = face.map((v) => v + 0.1);
    const j = judgePhonePunch(site, { ...near, descriptor: other }, ctx);
    expect(j.flags).toContain("face_mismatch");
    expect(j.faceDistance).toBeGreaterThan(0.5);
  });
  it("refuses without consent or without a required selfie", () => {
    expect(judgePhonePunch(site, near, { ...ctx, locationConsent: false }).verdict).toBe("rejected");
    expect(judgePhonePunch(site, { ...near, hasSelfie: false }, ctx).verdict).toBe("rejected");
  });
});

describe("face descriptors", () => {
  it("validates and compares", () => {
    const a = new Array(128).fill(0), b = new Array(128).fill(0.1);
    expect(isDescriptor(a)).toBe(true);
    expect(isDescriptor([1, 2])).toBe(false);
    expect(euclidean(a, b)).toBeCloseTo(Math.sqrt(128 * 0.01));
    expect(consistentSamples([a, a], 0.5)).toBe(true);
    expect(consistentSamples([a, b], 0.5)).toBe(false);
  });
});

describe("ZKTeco ATTLOG", () => {
  it("parses punches in the clock's local time and skips junk", () => {
    const r = parseAttLog("1001\t2026-07-15 09:00:05\t0\t15\t0\n1001\t2026-07-15 17:01:00\t1\t15\nbad line\n", tz);
    expect(r.logs).toHaveLength(2);
    expect(r.skipped).toBe(1);
    expect(r.logs[0].at.toISOString()).toBe("2026-07-15T06:00:05.000Z");
    expect(r.logs[0].direction).toBe("in");
    expect(r.logs[1].direction).toBe("out");
    expect(r.logs[0].verify).toBe(15);
  });
});

describe("performance", () => {
  it("objective progress in both directions", () => {
    expect(objectiveProgress({ baseline: 0, target: 100, current: 50, direction: "higher", weight: 1 })).toBe(50);
    expect(objectiveProgress({ baseline: 10, target: 2, current: 4, direction: "lower", weight: 1 })).toBe(75);
    expect(objectivesScore([
      { baseline: 0, target: 100, current: 100, direction: "higher", weight: 30 },
      { baseline: 0, target: 100, current: 50, direction: "higher", weight: 70 },
    ])).toBe(65);
  });
  it("competencies and overall rating", () => {
    const comps = [{ code: "a", name: "A", weight: 50 }, { code: "b", name: "B", weight: 50 }];
    expect(competencyScore(comps, { a: 5, b: 3 })).toBe(75);
    expect(competencyScore(comps, { a: 5 })).toBeNull();
    expect(overall(65, 75, 60)).toEqual({ score: 69, rating: "meets" });
  });
  it("surveys: validation, eNPS and the minimum group", () => {
    const qs = [{ id: "q1", type: "scale" as const, text: "" }, { id: "q2", type: "enps" as const, text: "" }];
    expect(validAnswers(qs, { q1: 6 })).toBe(false);
    expect(validAnswers(qs, { q1: 4, q2: 9 })).toBe(true);
    expect(surveyResults(qs, [{ q1: 4 }, { q1: 5 }])).toBeNull();
    const r = surveyResults(qs, [{ q1: 4, q2: 10 }, { q1: 5, q2: 9 }, { q1: 3, q2: 2 }])!;
    expect(r[0].average).toBe(4);
    expect(r[1].enps).toBe(33);
  });
});

describe("attendance → payroll inputs", () => {
  const d = (status: string, extra: Partial<Record<string, unknown>> = {}) => ({
    day: "2026-03-01", status, workedMinutes: 0, lateMinutes: 0, earlyLeaveMinutes: 0, overtimeDayMinutes: 0,
    overtimeNightMinutes: 0, restDayMinutes: 0, holidayMinutes: 0, leavePaid: null, waived: false, ...extra,
  }) as never;
  it("monthly-paid: absences, unpaid leave, lateness and overtime", () => {
    const { inputs } = inputsFromAttendance("monthly", [
      d("absent"), d("absent", { waived: true }), d("leave", { leavePaid: false }),
      d("present", { workedMinutes: 480, lateMinutes: 25, overtimeDayMinutes: 90 }),
    ]);
    expect(inputs).toEqual([
      { kind: "absence_days", quantity: "2", description: "1 absent, 1 unpaid leave" },
      { kind: "lateness_minutes", quantity: "25", description: "late arrival and early leave" },
      { kind: "overtime_day", quantity: "1.500", description: "day overtime" },
    ]);
  });
  it("hourly-paid: hours worked", () => {
    const { inputs } = inputsFromAttendance("hourly", [d("present", { workedMinutes: 450 })]);
    expect(inputs[0]).toEqual({ kind: "worked_hours", quantity: "7.500", description: "hours worked" });
  });
});
