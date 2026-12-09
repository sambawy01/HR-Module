import { redirect } from "next/navigation";
import Link from "next/link";
import { approvableEmployees, audit, requireUser } from "@/lib/auth/session";
import { q, tx, ymd } from "@/lib/db";
import { getT, pick } from "@/lib/i18n";
import { Button, Card, Flash, PageHead } from "@/components/ui";
import { str, withMsg } from "@/lib/format";
import { today } from "@/lib/hr/store";
import { addDays, isDay, weekday, zonedToUtc } from "@/lib/time";

/** Weeks start on Saturday (Egyptian working week). */
function weekStart(day: string): string {
  return addDays(day, -((weekday(day) + 1) % 7));
}

async function saveWeek(fd: FormData) {
  "use server";
  const u = await requireUser("attendance.review");
  const start = str(fd, "week");
  if (!isDay(start)) redirect("/shifts");
  const scope = await approvableEmployees(u);
  const templates = new Map((await q<{ id: string; starts_at: string; ends_at: string; break_minutes: number }>("SELECT id, starts_at::text, ends_at::text, break_minutes FROM shift_templates WHERE active")).map((x) => [x.id, x]));
  const emps = await q<{ id: string; site_id: string; tz: string }>(
    "SELECT e.id, e.site_id, s.timezone AS tz FROM employees e JOIN sites s ON s.id = e.site_id WHERE e.status = 'active' AND ($1::bigint[] IS NULL OR e.id = ANY($1))", [scope]);
  const publish = fd.get("publish") === "1";
  let n = 0;
  await tx(async (c) => {
    for (const e of emps) {
      for (let i = 0; i < 7; i++) {
        const day = addDays(start, i);
        const key = `s_${e.id}_${day}`;
        if (!fd.has(key)) continue;
        const tid = str(fd, key);
        if (tid === "") { await c.query("DELETE FROM shifts WHERE employee_id = $1 AND day = $2", [e.id, day]); continue; }
        const tpl = templates.get(tid);
        if (!tpl) continue;
        const s = zonedToUtc(day, tpl.starts_at.slice(0, 5), e.tz);
        let en = zonedToUtc(day, tpl.ends_at.slice(0, 5), e.tz);
        if (en <= s) en = zonedToUtc(addDays(day, 1), tpl.ends_at.slice(0, 5), e.tz);
        await c.query(
          `INSERT INTO shifts (employee_id, day, site_id, starts_at, ends_at, break_minutes, template_id, published) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (employee_id, day) DO UPDATE SET starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at,
             break_minutes = EXCLUDED.break_minutes, template_id = EXCLUDED.template_id, published = shifts.published OR EXCLUDED.published`,
          [e.id, day, e.site_id, s, en, tpl.break_minutes, tid, publish]);
        n++;
      }
    }
    if (publish) await c.query("UPDATE shifts SET published = true WHERE day BETWEEN $1 AND $2 AND ($3::bigint[] IS NULL OR employee_id = ANY($3))", [start, addDays(start, 6), scope]);
  });
  await audit(u.id, publish ? "shifts.publish" : "shifts.save", "week", start, { n });
  redirect(withMsg(`/shifts?week=${start}`, "msg", "1"));
}

async function copyLastWeek(fd: FormData) {
  "use server";
  const u = await requireUser("attendance.review");
  const start = str(fd, "week");
  if (!isDay(start)) redirect("/shifts");
  const scope = await approvableEmployees(u);
  await q(
    `INSERT INTO shifts (employee_id, day, site_id, starts_at, ends_at, break_minutes, template_id, published)
     SELECT employee_id, day + 7, site_id, starts_at + interval '7 days', ends_at + interval '7 days', break_minutes, template_id, false
       FROM shifts WHERE day BETWEEN ($1::date - 7) AND ($1::date - 1) AND ($2::bigint[] IS NULL OR employee_id = ANY($2))
     ON CONFLICT (employee_id, day) DO NOTHING`, [start, scope]);
  redirect(withMsg(`/shifts?week=${start}`, "msg", "1"));
}

export default async function ShiftsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser("attendance.review");
  const { t, locale } = await getT();
  const sp = await searchParams;
  const start = weekStart(isDay(sp.week) ? sp.week : today());
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const scope = await approvableEmployees(u);
  const emps = await q<{ id: string; name: string; name_ar: string; weekly_rest_days: number[] }>(
    `SELECT e.id, e.name, e.name_ar, s.weekly_rest_days FROM employees e JOIN sites s ON s.id = e.site_id
      WHERE e.status = 'active' AND ($1::bigint[] IS NULL OR e.id = ANY($1)) ORDER BY e.name`, [scope]);
  const templates = await q<{ id: string; code: string; name: string; starts_at: string; ends_at: string }>("SELECT id, code, name, starts_at::text, ends_at::text FROM shift_templates WHERE active ORDER BY starts_at");
  const shifts = await q<{ employee_id: string; day: Date; template_id: string | null; published: boolean }>(
    "SELECT employee_id, day, template_id, published FROM shifts WHERE day BETWEEN $1 AND $2", [start, addDays(start, 6)]);
  const cell = (e: string, d: string) => shifts.find((s) => s.employee_id === e && ymd(s.day) === d);
  const dayNames = locale === "ar" ? ["أحد", "اثنين", "ثلاثاء", "أربعاء", "خميس", "جمعة", "سبت"] : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const unpublished = shifts.filter((s) => !s.published).length;
  return (
    <div>
      <PageHead title={t("nav.shifts")} sub={`${start} – ${addDays(start, 6)}`}
        actions={<>
          <Link className="rounded-md border border-rule bg-surface px-3 py-1.5" href={`/shifts?week=${addDays(start, -7)}`}>‹</Link>
          <Link className="rounded-md border border-rule bg-surface px-3 py-1.5" href={`/shifts?week=${addDays(start, 7)}`}>›</Link>
          <form action={copyLastWeek}><input type="hidden" name="week" value={start} /><Button kind="secondary">{t("shifts.copy")}</Button></form>
        </>} />
      <Flash msg={sp.msg ? t("common.saved") : undefined} />
      {templates.length === 0 && <Card><p>{t("shifts.no_templates")}</p></Card>}
      <form action={saveWeek}>
        <input type="hidden" name="week" value={start} />
        <Card actions={<div className="flex items-center gap-2">{unpublished > 0 && <span className="text-xs text-warn">{t("shifts.unpublished", { n: unpublished })}</span>}<Button kind="secondary">{t("common.save")}</Button><Button name="publish" value="1">{t("shifts.publish")}</Button></div>}>
          <div className="overflow-x-auto">
            <table>
              <thead><tr><th>{t("common.employee")}</th>{days.map((d) => <th key={d} className="num">{dayNames[weekday(d)]}<br />{d.slice(5)}</th>)}</tr></thead>
              <tbody>{emps.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap">{pick(locale, e.name, e.name_ar)}</td>
                  {days.map((d) => {
                    const c = cell(e.id, d);
                    const rest = e.weekly_rest_days.map(Number).includes(weekday(d));
                    return (
                      <td key={d} className={rest ? "bg-wash" : ""}>
                        <select name={`s_${e.id}_${d}`} defaultValue={c?.template_id ?? ""} className={`min-w-24 text-xs ${c && !c.published ? "border-warn" : ""}`}>
                          <option value="">{t("shifts.off")}</option>
                          {templates.map((x) => <option key={x.id} value={x.id}>{x.code} {x.starts_at.slice(0, 5)}–{x.ends_at.slice(0, 5)}</option>)}
                        </select>
                      </td>
                    );
                  })}
                </tr>))}</tbody>
            </table>
          </div>
        </Card>
      </form>
    </div>
  );
}
