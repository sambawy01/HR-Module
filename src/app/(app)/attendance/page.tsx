import Link from "next/link";
import { redirect } from "next/navigation";
import { approvableEmployees, audit, canActOn, requireUser, visibleEmployees } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one, q, ymd } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, Empty, Flash, PageHead, Stat, Stats, Tabs, type Tone } from "@/components/ui";
import { hm, str, withMsg } from "@/lib/format";
import { recomputeAttendance, today } from "@/lib/hr/store";
import { addDays, isDay, isPeriod, localTime, periodBounds } from "@/lib/time";

const STATUS_TONE: Record<string, Tone> = { present: "good", absent: "bad", incomplete: "warn", leave: "info", holiday: "plain", rest: "plain", upcoming: "plain" };

async function review(fd: FormData) {
  "use server";
  const u = await requireUser("attendance.review");
  const id = Number(fd.get("punch"));
  const ok = fd.get("decision") === "accept";
  const p = await one<{ employee_id: string; at: Date }>("SELECT employee_id, at FROM punches WHERE id = $1", [id]);
  if (!p || !(await canActOn(u, Number(p.employee_id))) || Number(p.employee_id) === u.employeeId) redirect("/attendance?err=denied");
  await q("UPDATE punches SET verdict = $2, reviewed_by = $3, reviewed_at = now() WHERE id = $1", [id, ok ? "accepted" : "rejected", u.id]);
  await audit(u.id, ok ? "punch.accept" : "punch.reject", "punch", id);
  const d = ymd(p.at);
  await recomputeAttendance([Number(p.employee_id)], addDays(d, -1), addDays(d, 1));
  redirect(withMsg(str(fd, "back") || "/attendance", "msg", "saved"));
}

async function waive(fd: FormData) {
  "use server";
  const u = await requireUser("attendance.review");
  const emp = Number(fd.get("employee")), day = str(fd, "day"), reason = str(fd, "reason");
  if (!isDay(day) || reason.length < 4 || !(await canActOn(u, emp)) || emp === u.employeeId) redirect("/attendance?err=denied");
  await q("UPDATE attendance_days SET waived = true, waive_reason = $3, reviewed_by = $4 WHERE employee_id = $1 AND day = $2", [emp, day, reason, u.id]);
  await audit(u.id, "attendance.waive", "employee", emp, { day, reason });
  redirect(withMsg(str(fd, "back") || "/attendance", "msg", "saved"));
}

async function recompute(fd: FormData) {
  "use server";
  const u = await requireUser("attendance.review");
  const day = str(fd, "day");
  if (!isDay(day)) redirect("/attendance");
  const ids = await approvableEmployees(u);
  await recomputeAttendance(ids, day, day);
  redirect(withMsg(`/attendance?day=${day}`, "msg", "saved"));
}

export default async function AttendancePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const reviewer = can(u.role, "attendance.review");
  const view = reviewer ? (sp.view ?? "day") : "mine";
  const tabs = [
    ...(reviewer ? [{ key: "day", href: "/attendance?view=day", label: t("att.tab_day") }, { key: "flagged", href: "/attendance?view=flagged", label: t("att.tab_flagged") }] : []),
    ...(u.employeeId ? [{ key: "mine", href: "/attendance?view=mine", label: t("att.tab_mine") }] : []),
  ];
  const flash = <Flash msg={sp.msg ? t("common.saved") : undefined} err={sp.err ? t("common.denied") : undefined} />;

  if (view === "mine") {
    const period = isPeriod(sp.month) ? sp.month : today().slice(0, 7);
    const { from, to } = periodBounds(period);
    const rows = await q<{ day: Date; status: string; first_in: Date | null; last_out: Date | null; worked_minutes: number; late_minutes: number; early_leave_minutes: number; overtime_day_minutes: number; overtime_night_minutes: number; waived: boolean; tz: string }>(
      `SELECT a.*, s.timezone AS tz FROM attendance_days a JOIN employees e ON e.id = a.employee_id JOIN sites s ON s.id = e.site_id
        WHERE a.employee_id = $1 AND a.day BETWEEN $2 AND $3 ORDER BY a.day`, [u.employeeId, from, to]);
    const sum = (k: "worked_minutes" | "late_minutes" | "overtime_day_minutes") => rows.reduce((s, r) => s + r[k], 0);
    const prev = periodBounds(period).from; const prevMonth = addDays(prev, -1).slice(0, 7); const nextMonth = addDays(periodBounds(period).to, 1).slice(0, 7);
    return (
      <div>
        <PageHead title={t("nav.attendance")} sub={period} actions={<><Link className="text-accent" href={`/attendance?view=mine&month=${prevMonth}`}>‹ {prevMonth}</Link><Link className="text-accent" href={`/attendance?view=mine&month=${nextMonth}`}>{nextMonth} ›</Link></>} />
        <Tabs items={tabs} active="mine" />
        <Stats>
          <Stat label={t("att.days_present")} value={rows.filter((r) => r.status === "present" || r.status === "incomplete").length} />
          <Stat label={t("att.days_absent")} value={rows.filter((r) => r.status === "absent" && !r.waived).length} tone="bad" />
          <Stat label={t("att.late")} value={hm(sum("late_minutes"))} tone="warn" />
          <Stat label={t("att.worked")} value={hm(sum("worked_minutes"))} />
        </Stats>
        <Card>
          {rows.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
            <div className="overflow-x-auto"><table>
              <thead><tr><th>{t("common.date")}</th><th>{t("common.status")}</th><th>{t("att.in")}</th><th>{t("att.out")}</th><th>{t("att.worked")}</th><th>{t("att.late")}</th><th>{t("att.overtime")}</th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={ymd(r.day)}>
                  <td className="num">{ymd(r.day)}</td>
                  <td><Badge tone={STATUS_TONE[r.status]}>{t(`status.${r.status}` as Key)}</Badge>{r.waived && <> <Badge>{t("att.waived")}</Badge></>}</td>
                  <td className="num">{r.first_in ? localTime(r.first_in, r.tz) : "–"}</td>
                  <td className="num">{r.last_out ? localTime(r.last_out, r.tz) : "–"}</td>
                  <td className="num">{hm(r.worked_minutes)}</td>
                  <td className="num">{hm(r.late_minutes + r.early_leave_minutes)}</td>
                  <td className="num">{hm(r.overtime_day_minutes + r.overtime_night_minutes)}</td>
                </tr>))}</tbody>
            </table></div>
          )}
        </Card>
      </div>
    );
  }

  if (!reviewer) redirect("/");
  const scope = await approvableEmployees(u);

  if (view === "flagged") {
    const rows = await q<{ id: string; employee_id: string; name: string; name_ar: string; at: Date; direction: string; source: string; flags: string[]; distance_m: number | null; face_distance: number | null; selfie_file_id: string | null; tz: string }>(
      `SELECT p.id, p.employee_id, e.name, e.name_ar, p.at, p.direction, p.source, p.flags, p.distance_m, p.face_distance, p.selfie_file_id, s.timezone AS tz
         FROM punches p JOIN employees e ON e.id = p.employee_id JOIN sites s ON s.id = e.site_id
        WHERE p.verdict = 'flagged' AND p.reviewed_at IS NULL AND ($1::bigint[] IS NULL OR p.employee_id = ANY($1))
        ORDER BY p.at DESC LIMIT 200`, [scope]);
    return (
      <div>
        <PageHead title={t("nav.attendance")} sub={t("att.flagged_sub")} />
        <Tabs items={tabs} active="flagged" />
        {flash}
        {rows.length === 0 ? <Card><Empty>{t("att.no_flagged")}</Empty></Card> : (
          <div className="grid gap-3 md:grid-cols-2">
            {rows.map((r) => (
              <div key={r.id} className="flex gap-3 rounded-lg border border-rule bg-surface p-3">
                {r.selfie_file_id ? <img src={`/api/files/${r.selfie_file_id}`} alt="" className="h-24 w-24 rounded object-cover" /> : <div className="h-24 w-24 rounded bg-wash" />}
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{pick(locale, r.name, r.name_ar)}</div>
                  <div className="num text-sm text-ink-2">{ymd(r.at)} {localTime(r.at, r.tz)} · {t(`dir.${r.direction}` as Key)}</div>
                  <div className="my-1 flex flex-wrap gap-1">{r.flags.map((f) => <Badge key={f} tone="warn">{t(`flag.${f}` as Key)}</Badge>)}</div>
                  <div className="num text-xs text-ink-2">{r.distance_m !== null && `${t("att.distance")}: ${Math.round(r.distance_m)} m`} {r.face_distance !== null && `· ${t("att.face_distance")}: ${Number(r.face_distance).toFixed(2)}`}</div>
                  <form action={review} className="mt-2 flex gap-2">
                    <input type="hidden" name="punch" value={r.id} /><input type="hidden" name="back" value="/attendance?view=flagged" />
                    <Button name="decision" value="accept">{t("common.approve")}</Button>
                    <Button kind="danger" name="decision" value="reject">{t("common.reject")}</Button>
                  </form>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const day = isDay(sp.day) ? sp.day : today();
  const rows = await q<{ id: string; code: string; name: string; name_ar: string; status: string | null; first_in: Date | null; last_out: Date | null; worked_minutes: number | null; late_minutes: number | null; early_leave_minutes: number | null; overtime_day_minutes: number | null; overtime_night_minutes: number | null; waived: boolean | null; waive_reason: string | null; tz: string; dept: string | null }>(
    `SELECT e.id, e.code, e.name, e.name_ar, a.status, a.first_in, a.last_out, a.worked_minutes, a.late_minutes, a.early_leave_minutes,
            a.overtime_day_minutes, a.overtime_night_minutes, a.waived, a.waive_reason, s.timezone AS tz, d.name AS dept
       FROM employees e JOIN sites s ON s.id = e.site_id LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN attendance_days a ON a.employee_id = e.id AND a.day = $1
      WHERE e.status = 'active' AND ($2::bigint[] IS NULL OR e.id = ANY($2)) ORDER BY e.name`, [day, scope]);
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  const back = `/attendance?day=${day}`;
  return (
    <div>
      <PageHead title={t("nav.attendance")} sub={day}
        actions={<>
          <Link className="rounded-md border border-rule bg-surface px-3 py-1.5" href={`/attendance?day=${addDays(day, -1)}`}>‹</Link>
          <form className="flex gap-2"><input type="date" name="day" defaultValue={day} className="w-40" /><Button kind="secondary">{t("common.view")}</Button></form>
          <Link className="rounded-md border border-rule bg-surface px-3 py-1.5" href={`/attendance?day=${addDays(day, 1)}`}>›</Link>
          <form action={recompute}><input type="hidden" name="day" value={day} /><Button kind="secondary">{t("att.recompute")}</Button></form>
        </>} />
      <Tabs items={tabs} active="day" />
      {flash}
      <Stats>
        <Stat label={t("status.present")} value={count("present")} tone="good" />
        <Stat label={t("status.absent")} value={count("absent")} tone="bad" />
        <Stat label={t("att.late_people")} value={rows.filter((r) => (r.late_minutes ?? 0) > 0).length} tone="warn" />
        <Stat label={t("status.leave")} value={count("leave")} tone="info" />
      </Stats>
      <Card>
        <div className="overflow-x-auto"><table>
          <thead><tr><th>{t("common.employee")}</th><th>{t("common.status")}</th><th>{t("att.in")}</th><th>{t("att.out")}</th><th>{t("att.worked")}</th><th>{t("att.late")}</th><th>{t("att.overtime")}</th><th>{t("att.waive")}</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td><Link href={`/people/${r.id}`} className="font-medium hover:underline">{pick(locale, r.name, r.name_ar)}</Link><div className="text-xs text-ink-2">{r.code} · {r.dept ?? ""}</div></td>
              <td>{r.status ? <Badge tone={STATUS_TONE[r.status]}>{t(`status.${r.status}` as Key)}</Badge> : <Badge>{t("status.not_computed")}</Badge>}</td>
              <td className="num">{r.first_in ? localTime(r.first_in, r.tz) : "–"}</td>
              <td className="num">{r.last_out ? localTime(r.last_out, r.tz) : "–"}</td>
              <td className="num">{hm(r.worked_minutes ?? 0)}</td>
              <td className="num">{hm((r.late_minutes ?? 0) + (r.early_leave_minutes ?? 0))}</td>
              <td className="num">{hm((r.overtime_day_minutes ?? 0) + (r.overtime_night_minutes ?? 0))}</td>
              <td>{r.waived ? <span className="text-xs text-ink-2">{t("att.waived")}: {r.waive_reason}</span>
                : (r.status === "absent" || (r.late_minutes ?? 0) > 0 || (r.early_leave_minutes ?? 0) > 0) && Number(r.id) !== u.employeeId ? (
                  <form action={waive} className="flex gap-1">
                    <input type="hidden" name="employee" value={r.id} /><input type="hidden" name="day" value={day} /><input type="hidden" name="back" value={back} />
                    <input name="reason" placeholder={t("common.reason")} minLength={4} required className="w-32 text-xs" />
                    <Button kind="secondary">{t("att.waive")}</Button>
                  </form>) : null}</td>
            </tr>))}</tbody>
        </table></div>
      </Card>
    </div>
  );
}
