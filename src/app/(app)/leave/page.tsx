import Link from "next/link";
import { redirect } from "next/navigation";
import { approvableEmployees, audit, canActOn, requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one, q, tx, ymd } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, Empty, Field, Flash, Grid, PageHead, Stat, Stats, Tabs, type Tone } from "@/components/ui";
import { n2, str, withMsg } from "@/lib/format";
import { annualBalance, loadRules, recomputeAttendance, storeFile, takenThisYear, today } from "@/lib/hr/store";
import { annualEntitlement, leaveDays, leaveRefusal } from "@/lib/hr/leave";
import { rulesInForce } from "@/lib/hr/rules";
import { isDay } from "@/lib/time";

const TONE: Record<string, Tone> = { pending: "warn", approved: "good", rejected: "bad", cancelled: "plain" };

async function workingDays(employeeId: number, from: string, to: string): Promise<number> {
  const site = await one<{ weekly_rest_days: number[] }>("SELECT s.weekly_rest_days FROM employees e JOIN sites s ON s.id = e.site_id WHERE e.id = $1", [employeeId]);
  const hol = await q<{ day: Date }>("SELECT day FROM public_holidays WHERE day BETWEEN $1 AND $2", [from, to]);
  return leaveDays(from, to, (site?.weekly_rest_days ?? [5]).map(Number), new Set(hol.map((h) => ymd(h.day))));
}

async function requestLeave(fd: FormData) {
  "use server";
  const u = await requireUser();
  const target = can(u.role, "people.edit") && fd.get("employee") ? Number(fd.get("employee")) : u.employeeId;
  if (!target) redirect("/leave");
  const code = str(fd, "code"), from = str(fd, "from"), to = str(fd, "to"), reason = str(fd, "reason");
  if (!isDay(from) || !isDay(to) || to < from) redirect("/leave?err=dates");
  const lt = await one<{ uses_annual: boolean; max_days_year: number | null; active: boolean }>("SELECT uses_annual, max_days_year, active FROM leave_types WHERE code = $1", [code]);
  if (!lt?.active) redirect("/leave?err=type");
  const overlap = await one("SELECT 1 FROM leave_requests WHERE employee_id = $1 AND status IN ('pending','approved') AND starts_on <= $3 AND ends_on >= $2", [target, from, to]);
  if (overlap) redirect("/leave?err=overlap");
  const days = await workingDays(target, from, to);
  const year = Number(from.slice(0, 4));
  const refusal = leaveRefusal({ code, usesAnnual: lt.uses_annual, maxDaysYear: lt.max_days_year, days,
    annualBalance: await annualBalance(target, year) - (await pendingAnnual(target, year)), takenThisYearOfType: await takenThisYear(target, code, year) });
  if (refusal) redirect(`/leave?err=${refusal}`);
  const file = fd.get("attachment");
  await tx(async (c) => {
    const r = await c.query<{ id: string }>(
      "INSERT INTO leave_requests (employee_id, leave_code, starts_on, ends_on, days, reason) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [target, code, from, to, days, reason.slice(0, 500)]);
    if (file instanceof File && file.size > 0) {
      const fid = await storeFile(c, file, { visibility: "employee", employeeId: target, by: u.id });
      await c.query("INSERT INTO employee_documents (employee_id, doc_type, file_id, note, uploaded_by) VALUES ($1, 'medical', $2, $3, $4)",
        [target, fid, `Leave request ${r.rows[0].id}`, u.id]);
    }
  });
  await audit(u.id, "leave.request", "employee", target, { code, from, to, days });
  redirect("/leave?msg=1");
}

async function pendingAnnual(employeeId: number, year: number): Promise<number> {
  const r = await one<{ d: string }>(
    `SELECT COALESCE(sum(r.days),0)::text AS d FROM leave_requests r JOIN leave_types t ON t.code = r.leave_code
      WHERE r.employee_id = $1 AND r.status = 'pending' AND t.uses_annual AND r.starts_on BETWEEN $2 AND $3`, [employeeId, `${year}-01-01`, `${year}-12-31`]);
  return Number(r?.d ?? 0);
}

async function decide(fd: FormData) {
  "use server";
  const u = await requireUser("leave.approve");
  const id = Number(fd.get("id"));
  const approve = fd.get("decision") === "approve";
  const r = await one<{ employee_id: string; starts_on: Date; ends_on: Date; days: string; status: string; uses_annual: boolean }>(
    `SELECT r.employee_id, r.starts_on, r.ends_on, r.days, r.status, t.uses_annual FROM leave_requests r JOIN leave_types t ON t.code = r.leave_code WHERE r.id = $1`, [id]);
  const emp = r ? Number(r.employee_id) : 0;
  if (!r || r.status !== "pending" || emp === u.employeeId || !(await canActOn(u, emp))) redirect("/leave?view=approvals&err=denied");
  await tx(async (c) => {
    await c.query("UPDATE leave_requests SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1 AND status = 'pending'",
      [id, approve ? "approved" : "rejected", u.id, str(fd, "note").slice(0, 300)]);
    if (approve && r.uses_annual) {
      await c.query("INSERT INTO leave_ledger (employee_id, day, days, kind, request_id, created_by) VALUES ($1, $2, $3, 'taken', $4, $5)",
        [emp, ymd(r.starts_on), -Number(r.days), id, u.id]);
    }
  });
  await audit(u.id, approve ? "leave.approve" : "leave.reject", "leave_request", id);
  if (approve && ymd(r.starts_on) <= today()) await recomputeAttendance([emp], ymd(r.starts_on), ymd(r.ends_on) < today() ? ymd(r.ends_on) : today());
  redirect("/leave?view=approvals&msg=1");
}

async function cancel(fd: FormData) {
  "use server";
  const u = await requireUser();
  await q("UPDATE leave_requests SET status = 'cancelled' WHERE id = $1 AND employee_id = $2 AND status = 'pending'", [Number(fd.get("id")), u.employeeId]);
  redirect("/leave?msg=1");
}

async function adjust(fd: FormData) {
  "use server";
  const u = await requireUser("people.edit");
  const emp = Number(fd.get("employee")), days = Number(fd.get("days")), note = str(fd, "note");
  if (!Number.isFinite(days) || days === 0 || Math.abs(days) > 60 || note.length < 3) redirect("/leave?view=balances&err=invalid");
  await q("INSERT INTO leave_ledger (employee_id, day, days, kind, note, created_by) VALUES ($1, $2, $3, 'adjustment', $4, $5)", [emp, today(), days, note, u.id]);
  await audit(u.id, "leave.adjust", "employee", emp, { days, note });
  redirect("/leave?view=balances&msg=1");
}

export default async function LeavePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const approver = can(u.role, "leave.approve");
  const hr = can(u.role, "people.edit");
  const view = sp.view ?? (u.employeeId ? "mine" : "approvals");
  const year = Number(today().slice(0, 4));
  const types = await q<{ code: string; name: string; name_ar: string; uses_annual: boolean; max_days_year: number | null }>("SELECT code, name, name_ar, uses_annual, max_days_year FROM leave_types WHERE active ORDER BY uses_annual DESC, code");
  const tabs = [
    ...(u.employeeId ? [{ key: "mine", href: "/leave?view=mine", label: t("leave.tab_mine") }] : []),
    ...(approver ? [{ key: "approvals", href: "/leave?view=approvals", label: t("leave.tab_approvals") }] : []),
    ...(approver ? [{ key: "calendar", href: "/leave?view=calendar", label: t("leave.tab_calendar") }] : []),
    ...(hr ? [{ key: "balances", href: "/leave?view=balances", label: t("leave.tab_balances") }] : []),
  ];
  const errKey = sp.err ? (`leave.err.${sp.err}` as Key) : null;
  const flash = <Flash msg={sp.msg ? t("common.saved") : undefined} err={errKey ? t(errKey) : undefined} />;

  if (view === "mine" && u.employeeId) {
    const e = await one<{ hire_date: Date; birth_date: Date | null; disabled: boolean }>("SELECT hire_date, birth_date, disabled FROM employees WHERE id = $1", [u.employeeId]);
    const rules = rulesInForce(await loadRules(), today());
    const ent = annualEntitlement(rules, { hireDate: ymd(e!.hire_date), birthDate: e!.birth_date ? ymd(e!.birth_date) : null, disabled: e!.disabled }, today());
    const bal = await annualBalance(u.employeeId, year);
    const pend = await pendingAnnual(u.employeeId, year);
    const sick = await takenThisYear(u.employeeId, "sick", year);
    const emerg = await takenThisYear(u.employeeId, "emergency", year);
    const reqs = await q<{ id: string; leave_code: string; starts_on: Date; ends_on: Date; days: string; status: string; reason: string; decision_note: string }>(
      "SELECT id, leave_code, starts_on, ends_on, days, status, reason, decision_note FROM leave_requests WHERE employee_id = $1 ORDER BY starts_on DESC LIMIT 50", [u.employeeId]);
    const tname = (c: string) => { const x = types.find((y) => y.code === c); return x ? pick(locale, x.name, x.name_ar) : c; };
    return (
      <div>
        <PageHead title={t("nav.leave")} />
        <Tabs items={tabs} active="mine" />
        {flash}
        <Stats>
          <Stat label={t("leave.annual_balance")} value={n2(bal - pend)} hint={pend ? t("leave.pending_hint", { n: n2(pend) }) : undefined} tone="good" />
          <Stat label={t("leave.entitlement")} value={ent} hint={t("leave.per_year")} />
          <Stat label={t("leave.emergency_used")} value={`${n2(emerg)} / 7`} />
          <Stat label={t("leave.sick_used")} value={n2(sick)} />
        </Stats>
        <Card title={t("leave.new")}>
          <form action={requestLeave} className="space-y-3">
            <Grid cols={4}>
              <Field label={t("common.type")}><select name="code">{types.map((x) => <option key={x.code} value={x.code}>{pick(locale, x.name, x.name_ar)}</option>)}</select></Field>
              <Field label={t("common.from")}><input type="date" name="from" required /></Field>
              <Field label={t("common.to")}><input type="date" name="to" required /></Field>
              <Field label={t("leave.attachment")} hint={t("leave.attachment_hint")}><input type="file" name="attachment" accept="application/pdf,image/*" /></Field>
            </Grid>
            <Field label={t("common.reason")}><textarea name="reason" rows={2} maxLength={500} /></Field>
            <Button>{t("common.submit")}</Button>
          </form>
        </Card>
        <Card title={t("leave.my_requests")}>
          {reqs.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
            <table><thead><tr><th>{t("common.type")}</th><th>{t("common.from")}</th><th>{t("common.to")}</th><th>{t("common.days")}</th><th>{t("common.status")}</th><th /></tr></thead>
              <tbody>{reqs.map((r) => (
                <tr key={r.id}><td>{tname(r.leave_code)}</td><td className="num">{ymd(r.starts_on)}</td><td className="num">{ymd(r.ends_on)}</td><td className="num">{n2(r.days)}</td>
                  <td><Badge tone={TONE[r.status]}>{t(`req.${r.status}` as Key)}</Badge>{r.decision_note && <div className="text-xs text-ink-2">{r.decision_note}</div>}</td>
                  <td>{r.status === "pending" && <form action={cancel}><input type="hidden" name="id" value={r.id} /><Button kind="secondary">{t("common.cancel")}</Button></form>}</td></tr>))}
              </tbody></table>)}
        </Card>
      </div>
    );
  }

  if (view === "approvals" && approver) {
    const scope = await approvableEmployees(u);
    const reqs = await q<{ id: string; employee_id: string; name: string; name_ar: string; leave_code: string; starts_on: Date; ends_on: Date; days: string; reason: string; created_at: Date }>(
      `SELECT r.id, r.employee_id, e.name, e.name_ar, r.leave_code, r.starts_on, r.ends_on, r.days, r.reason, r.created_at
         FROM leave_requests r JOIN employees e ON e.id = r.employee_id
        WHERE r.status = 'pending' AND ($1::bigint[] IS NULL OR r.employee_id = ANY($1)) AND r.employee_id IS DISTINCT FROM $2 ORDER BY r.starts_on`, [scope, u.employeeId]);
    return (
      <div>
        <PageHead title={t("nav.leave")} sub={t("leave.approvals_sub")} />
        <Tabs items={tabs} active="approvals" />
        {flash}
        <Card>
          {reqs.length === 0 ? <Empty>{t("leave.no_pending")}</Empty> : (
            <table><thead><tr><th>{t("common.employee")}</th><th>{t("common.type")}</th><th>{t("common.from")} – {t("common.to")}</th><th>{t("common.days")}</th><th>{t("leave.balance")}</th><th>{t("common.actions")}</th></tr></thead>
              <tbody>{await Promise.all(reqs.map(async (r) => {
                const bal = await annualBalance(Number(r.employee_id), Number(ymd(r.starts_on).slice(0, 4)));
                const tp = types.find((x) => x.code === r.leave_code);
                return (
                  <tr key={r.id}>
                    <td><Link className="font-medium hover:underline" href={`/people/${r.employee_id}`}>{pick(locale, r.name, r.name_ar)}</Link>{r.reason && <div className="text-xs text-ink-2">{r.reason}</div>}</td>
                    <td>{tp ? pick(locale, tp.name, tp.name_ar) : r.leave_code}</td>
                    <td className="num">{ymd(r.starts_on)} – {ymd(r.ends_on)}</td>
                    <td className="num">{n2(r.days)}</td>
                    <td className="num">{tp?.uses_annual ? n2(bal) : "–"}</td>
                    <td><form action={decide} className="flex flex-wrap gap-1"><input type="hidden" name="id" value={r.id} />
                      <input name="note" placeholder={t("common.notes")} className="w-28 text-xs" />
                      <Button name="decision" value="approve">{t("common.approve")}</Button><Button kind="danger" name="decision" value="reject">{t("common.reject")}</Button></form></td>
                  </tr>);
              }))}</tbody></table>)}
        </Card>
      </div>
    );
  }

  if (view === "calendar" && approver) {
    const scope = await approvableEmployees(u);
    const rows = await q<{ name: string; name_ar: string; leave_code: string; starts_on: Date; ends_on: Date; days: string }>(
      `SELECT e.name, e.name_ar, r.leave_code, r.starts_on, r.ends_on, r.days FROM leave_requests r JOIN employees e ON e.id = r.employee_id
        WHERE r.status = 'approved' AND r.ends_on >= $1 AND r.starts_on <= ($1::date + 60) AND ($2::bigint[] IS NULL OR r.employee_id = ANY($2)) ORDER BY r.starts_on`, [today(), scope]);
    return (
      <div>
        <PageHead title={t("nav.leave")} sub={t("leave.calendar_sub")} />
        <Tabs items={tabs} active="calendar" />
        <Card>{rows.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
          <table><thead><tr><th>{t("common.employee")}</th><th>{t("common.type")}</th><th>{t("common.from")}</th><th>{t("common.to")}</th><th>{t("common.days")}</th></tr></thead>
            <tbody>{rows.map((r, i) => { const tp = types.find((x) => x.code === r.leave_code); return (
              <tr key={i}><td>{pick(locale, r.name, r.name_ar)}</td><td>{tp ? pick(locale, tp.name, tp.name_ar) : r.leave_code}</td><td className="num">{ymd(r.starts_on)}</td><td className="num">{ymd(r.ends_on)}</td><td className="num">{n2(r.days)}</td></tr>); })}</tbody></table>)}
        </Card>
      </div>
    );
  }

  if (view === "balances" && hr) {
    const rows = await q<{ id: string; code: string; name: string; name_ar: string; bal: string; taken: string }>(
      `SELECT e.id, e.code, e.name, e.name_ar,
              COALESCE((SELECT sum(days) FROM leave_ledger l WHERE l.employee_id = e.id AND l.day BETWEEN $1 AND $2), 0)::text AS bal,
              COALESCE((SELECT -sum(days) FROM leave_ledger l WHERE l.employee_id = e.id AND l.kind = 'taken' AND l.day BETWEEN $1 AND $2), 0)::text AS taken
         FROM employees e WHERE e.status = 'active' ORDER BY e.name`, [`${year}-01-01`, `${year}-12-31`]);
    return (
      <div>
        <PageHead title={t("nav.leave")} sub={t("leave.balances_sub", { year })} />
        <Tabs items={tabs} active="balances" />
        {flash}
        <Card>
          <table><thead><tr><th>{t("common.employee")}</th><th>{t("leave.taken")}</th><th>{t("leave.balance")}</th><th>{t("leave.adjust")}</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}><td>{pick(locale, r.name, r.name_ar)} <span className="text-xs text-ink-2">{r.code}</span></td><td className="num">{n2(r.taken)}</td><td className="num font-medium">{n2(r.bal)}</td>
                <td><form action={adjust} className="flex gap-1"><input type="hidden" name="employee" value={r.id} />
                  <input name="days" type="number" step="0.5" className="w-20" placeholder="±" required /><input name="note" placeholder={t("common.reason")} className="w-36" required minLength={3} />
                  <Button kind="secondary">{t("common.save")}</Button></form></td></tr>))}</tbody></table>
        </Card>
      </div>
    );
  }
  redirect("/leave");
}
