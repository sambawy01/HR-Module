/**
 * Database side of the HR rules: loads what the pure functions need and stores
 * what they compute. Every function here is safe to run twice.
 */
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { q, tx, ymd } from "../db";
import { computeDay } from "./attendance";
import { rulesFromRow, rulesInForce, type HrRules } from "./rules";
import { annualEntitlement, monthlyAccrual } from "./leave";
import { DEFAULT_TZ, addDays, daysBetween, localDay } from "../time";

export async function loadRules(): Promise<HrRules[]> {
  return (await q("SELECT * FROM hr_rules ORDER BY effective_from")).map(rulesFromRow);
}

export async function rulesOn(day: string): Promise<HrRules> {
  return rulesInForce(await loadRules(), day);
}

export function today(tz = DEFAULT_TZ): string {
  return localDay(new Date(), tz);
}

/** Recompute attendance_days for these people over [from, to]. A reviewer's waiver is kept. */
export async function recomputeAttendance(employeeIds: number[] | null, from: string, to: string, now = new Date()): Promise<number> {
  const rules = await loadRules();
  const emps = await q<{ id: string; tz: string; hire_date: Date; termination_date: Date | null }>(
    `SELECT e.id, s.timezone AS tz, e.hire_date, e.termination_date FROM employees e JOIN sites s ON s.id = e.site_id
      WHERE ($1::bigint[] IS NULL OR e.id = ANY($1)) AND e.status <> 'left'`, [employeeIds]);
  if (!emps.length) return 0;
  const ids = emps.map((e) => Number(e.id));
  const [shifts, punches, leaves, hols] = await Promise.all([
    q<{ id: string; employee_id: string; day: Date; starts_at: Date; ends_at: Date; break_minutes: number }>(
      "SELECT id, employee_id, day, starts_at, ends_at, break_minutes FROM shifts WHERE employee_id = ANY($1) AND day BETWEEN $2 AND $3", [ids, from, to]),
    q<{ employee_id: string; at: Date; direction: "in" | "out" | "auto" }>(
      `SELECT employee_id, at, direction FROM punches WHERE employee_id = ANY($1) AND verdict <> 'rejected'
         AND at >= ($2::date - 1) AND at < ($3::date + 2) ORDER BY at`, [ids, from, to]),
    q<{ employee_id: string; starts_on: Date; ends_on: Date; leave_code: string; paid: boolean }>(
      `SELECT r.employee_id, r.starts_on, r.ends_on, r.leave_code, t.paid FROM leave_requests r JOIN leave_types t ON t.code = r.leave_code
        WHERE r.employee_id = ANY($1) AND r.status = 'approved' AND r.starts_on <= $3 AND r.ends_on >= $2`, [ids, from, to]),
    q<{ day: Date }>("SELECT day FROM public_holidays WHERE day BETWEEN $1 AND $2", [from, to]),
  ]);
  const holidays = new Set(hols.map((h) => ymd(h.day)));
  let n = 0;
  await tx(async (c) => {
    for (const e of emps) {
      const eid = Number(e.id);
      const start = ymd(e.hire_date) > from ? ymd(e.hire_date) : from;
      const end = e.termination_date && ymd(e.termination_date) < to ? ymd(e.termination_date) : to;
      for (const day of daysBetween(start, end)) {
        const sh = shifts.find((s) => Number(s.employee_id) === eid && ymd(s.day) === day);
        // A punch belongs to the day of its shift when it falls within 6 hours of it, else to its own local day.
        const mine = punches.filter((p) => {
          if (Number(p.employee_id) !== eid) return false;
          if (sh) return p.at.getTime() >= sh.starts_at.getTime() - 6 * 3600e3 && p.at.getTime() <= sh.ends_at.getTime() + 6 * 3600e3;
          return localDay(p.at, e.tz) === day;
        });
        const lv = leaves.find((l) => Number(l.employee_id) === eid && ymd(l.starts_on) <= day && ymd(l.ends_on) >= day);
        const r = computeDay({
          day, tz: e.tz, now, holiday: holidays.has(day), rules: rulesInForce(rules, day),
          shift: sh ? { id: Number(sh.id), startsAt: sh.starts_at, endsAt: sh.ends_at, breakMinutes: sh.break_minutes } : null,
          punches: mine.map((p) => ({ at: p.at, direction: p.direction })),
          leave: lv ? { code: lv.leave_code, paid: lv.paid } : null,
        });
        await c.query(
          `INSERT INTO attendance_days (employee_id, day, status, shift_id, first_in, last_out, scheduled_minutes, worked_minutes,
             late_minutes, early_leave_minutes, overtime_day_minutes, overtime_night_minutes, rest_day_minutes, holiday_minutes, leave_code, computed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now())
           ON CONFLICT (employee_id, day) DO UPDATE SET status = EXCLUDED.status, shift_id = EXCLUDED.shift_id,
             first_in = EXCLUDED.first_in, last_out = EXCLUDED.last_out, scheduled_minutes = EXCLUDED.scheduled_minutes,
             worked_minutes = EXCLUDED.worked_minutes, late_minutes = EXCLUDED.late_minutes,
             early_leave_minutes = EXCLUDED.early_leave_minutes, overtime_day_minutes = EXCLUDED.overtime_day_minutes,
             overtime_night_minutes = EXCLUDED.overtime_night_minutes, rest_day_minutes = EXCLUDED.rest_day_minutes,
             holiday_minutes = EXCLUDED.holiday_minutes, leave_code = EXCLUDED.leave_code, computed_at = now()`,
          [eid, day, r.status, r.shiftId, r.firstIn, r.lastOut, r.scheduledMinutes, r.workedMinutes, r.lateMinutes,
            r.earlyLeaveMinutes, r.overtimeDayMinutes, r.overtimeNightMinutes, r.restDayMinutes, r.holidayMinutes, r.leaveCode]);
        n++;
      }
    }
  });
  return n;
}

/** Annual balance (annual + emergency come from it): the ledger sum for the calendar year. */
export async function annualBalance(employeeId: number, year: number): Promise<number> {
  const r = await q<{ b: string }>(
    `SELECT COALESCE(sum(days), 0)::text AS b FROM leave_ledger WHERE employee_id = $1 AND day BETWEEN $2 AND $3`,
    [employeeId, `${year}-01-01`, `${year}-12-31`]);
  return Number(r[0].b);
}

export async function takenThisYear(employeeId: number, code: string, year: number): Promise<number> {
  const r = await q<{ d: string }>(
    `SELECT COALESCE(sum(days), 0)::text AS d FROM leave_requests WHERE employee_id = $1 AND leave_code = $2
       AND status IN ('approved', 'pending') AND starts_on BETWEEN $3 AND $4`, [employeeId, code, `${year}-01-01`, `${year}-12-31`]);
  return Number(r[0].d);
}

/** Monthly accrual for every active employee (idempotent per employee per month). */
export async function accrueLeave(period: string): Promise<number> {
  const rules = await loadRules();
  const day = `${period}-01`;
  const emps = await q<{ id: string; hire_date: Date; birth_date: Date | null; disabled: boolean }>(
    "SELECT id, hire_date, birth_date, disabled FROM employees WHERE status = 'active' AND hire_date <= ($1::date + interval '1 month' - interval '1 day')", [day]);
  let n = 0;
  for (const e of emps) {
    const ent = annualEntitlement(rulesInForce(rules, day), {
      hireDate: ymd(e.hire_date), birthDate: e.birth_date ? ymd(e.birth_date) : null, disabled: e.disabled }, day);
    const r = await q(
      `INSERT INTO leave_ledger (employee_id, day, days, kind, accrual_key, note) VALUES ($1, $2, $3, 'accrual', $4, $5)
       ON CONFLICT (employee_id, accrual_key) DO NOTHING RETURNING id`,
      [e.id, day, monthlyAccrual(ent), period, `${ent} days a year`]);
    n += r.length;
  }
  return n;
}

export const ALLOWED_MIME = new Set([
  "application/pdf", "image/jpeg", "image/png", "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);
/** 10 MB on your own server; set MAX_UPLOAD_MB=4 on Vercel, whose requests stop at 4.5 MB. */
export const MAX_FILE = Math.min(10, Number(process.env.MAX_UPLOAD_MB ?? 10)) * 1024 * 1024;

/** Checks the first bytes so a renamed file cannot pass as a PDF or image. */
export function sniffMime(buf: Buffer, declared: string): string | null {
  const head = buf.subarray(0, 8);
  if (head.subarray(0, 4).toString("latin1") === "%PDF") return "application/pdf";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (head[0] === 0x50 && head[1] === 0x4b && declared.startsWith("application/vnd.openxmlformats")) return declared;
  return null;
}

export async function storeFile(c: PoolClient | null, f: File, opts: { visibility: "employee" | "hr" | "public"; employeeId: number | null; by: number | null }): Promise<number> {
  if (f.size === 0 || f.size > MAX_FILE) throw new Error("file_size");
  const buf = Buffer.from(await f.arrayBuffer());
  const mime = sniffMime(buf, f.type);
  if (!mime || !ALLOWED_MIME.has(mime)) throw new Error("file_type");
  const sha = createHash("sha256").update(buf).digest("hex");
  const name = f.name.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 200) || "file";
  const sql = `INSERT INTO files (filename, mime, size_bytes, sha256, content, visibility, employee_id, uploaded_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`;
  const params = [name, mime, buf.length, sha, buf, opts.visibility, opts.employeeId, opts.by];
  const rows = c ? (await c.query<{ id: string }>(sql, params)).rows : await q<{ id: string }>(sql, params);
  return Number(rows[0].id);
}

/** Removes selfies and exact coordinates older than the retention period (PDPL). */
export async function purgeBiometrics(): Promise<number> {
  const rules = await rulesOn(today());
  const old = await q<{ id: string; selfie_file_id: string | null }>(
    `SELECT id, selfie_file_id FROM punches WHERE biometrics_purged_at IS NULL AND source = 'phone'
       AND at < now() - make_interval(days => $1)`, [rules.biometricRetentionDays]);
  if (!old.length) return 0;
  await tx(async (c) => {
    await c.query(`UPDATE punches SET latitude = NULL, longitude = NULL, selfie_file_id = NULL, biometrics_purged_at = now()
                    WHERE id = ANY($1)`, [old.map((o) => o.id)]);
    const files = old.map((o) => o.selfie_file_id).filter(Boolean);
    if (files.length) await c.query("DELETE FROM files WHERE id = ANY($1)", [files]);
  });
  return old.length;
}

export function yesterday(): string {
  return addDays(today(), -1);
}
