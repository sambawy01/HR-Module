import Link from "next/link";
import { redirect } from "next/navigation";
import { audit, requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { q } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, Empty, Field, Flash, Grid, PageHead, type Tone } from "@/components/ui";
import { money, str } from "@/lib/format";
import { ensurePeriod } from "@/lib/payroll/run";
import { parseAmountToMinor } from "@/lib/payroll/money";
import { isPeriod } from "@/lib/time";
import { today } from "@/lib/hr/store";

const STATUS_TONE: Record<string, Tone> = { open: "plain", calculated: "warn", approved: "info", paid: "good" };

async function openPeriod(fd: FormData) {
  "use server";
  const u = await requireUser("payroll.run");
  const p = str(fd, "period");
  if (!isPeriod(p)) redirect("/payroll?err=1");
  await ensurePeriod(p);
  await audit(u.id, "payroll.open", "period", p);
  redirect(`/payroll/${p}`);
}

async function addLoan(fd: FormData) {
  "use server";
  const u = await requireUser("payroll.run");
  try {
    const principal = parseAmountToMinor(str(fd, "principal")), inst = parseAmountToMinor(str(fd, "instalment"));
    const first = str(fd, "first");
    if (!isPeriod(first) || inst > principal || inst <= BigInt(0)) throw new Error("bad");
    await q("INSERT INTO loans (employee_id, kind, principal_minor, instalment_minor, remaining_minor, first_period, note, created_by) VALUES ($1,$2,$3,$4,$3,$5,$6,$7)",
      [Number(fd.get("employee")), str(fd, "kind") === "loan" ? "loan" : "advance", principal.toString(), inst.toString(), first, str(fd, "note"), u.id]);
  } catch { redirect("/payroll?err=1"); }
  redirect("/payroll?msg=1");
}

export default async function PayrollPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  if (!can(u.role, "payroll.run") && !can(u.role, "payroll.view")) redirect("/?denied=1");
  const { t, locale } = await getT();
  const sp = await searchParams;
  const runner = can(u.role, "payroll.run");
  const periods = await q<{ period: string; status: string; n: string; net: string | null; cost: string | null; usali_sent_at: Date | null }>(
    `SELECT p.period, p.status, p.usali_sent_at, count(s.id)::text AS n, sum(s.net_minor)::text AS net, sum(s.employer_cost_minor)::text AS cost
       FROM payroll_periods p LEFT JOIN payslips s ON s.period = p.period GROUP BY p.period ORDER BY p.period DESC`);
  const loans = await q<{ id: string; name: string; name_ar: string; kind: string; principal_minor: string; instalment_minor: string; remaining_minor: string; first_period: string }>(
    "SELECT l.*, e.name, e.name_ar FROM loans l JOIN employees e ON e.id = l.employee_id WHERE l.remaining_minor > 0 ORDER BY l.created_at DESC");
  const emps = runner ? await q<{ id: string; name: string; name_ar: string; code: string }>("SELECT id, name, name_ar, code FROM employees WHERE status = 'active' ORDER BY name") : [];
  const pending = await q<{ n: string }>("SELECT count(*)::text AS n FROM payroll_rule_sets WHERE needs_confirmation");
  return (
    <div>
      <PageHead title={t("nav.payroll")} sub={t("pay.sub")} />
      <Flash msg={sp.msg ? t("common.saved") : undefined} err={sp.err ? t("pay.err.input") : undefined} />
      {Number(pending[0].n) > 0 && <p className="mb-4 rounded-md bg-warn-wash px-4 py-2 text-sm text-warn">{t("pay.rules_unconfirmed", { n: pending[0].n })}</p>}
      {runner && (
        <Card title={t("pay.open_month")}>
          <form action={openPeriod} className="flex items-end gap-2">
            <Field label={t("common.month")}><input type="month" name="period" defaultValue={today().slice(0, 7)} required /></Field>
            <Button>{t("pay.open")}</Button>
          </form>
        </Card>
      )}
      <Card title={t("pay.runs")}>
        {periods.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
          <table><thead><tr><th>{t("common.month")}</th><th>{t("common.status")}</th><th>{t("pay.people")}</th><th>{t("pay.net_total")}</th><th>{t("pay.cost_total")}</th><th>USALI-12</th></tr></thead>
            <tbody>{periods.map((p) => (
              <tr key={p.period}><td><Link className="num font-medium text-accent hover:underline" href={`/payroll/${p.period}`}>{p.period}</Link></td>
                <td><Badge tone={STATUS_TONE[p.status]}>{t(`pay.status.${p.status}` as Key)}</Badge></td>
                <td className="num">{p.n}</td><td className="num">{money(p.net)}</td><td className="num">{money(p.cost)}</td>
                <td>{p.usali_sent_at ? <Badge tone="good">{t("pay.sent")}</Badge> : "–"}</td></tr>))}</tbody></table>)}
      </Card>
      <Card title={t("pay.loans")}>
        {loans.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
          <table className="mb-4"><thead><tr><th>{t("common.employee")}</th><th>{t("common.type")}</th><th>{t("pay.principal")}</th><th>{t("pay.instalment")}</th><th>{t("pay.remaining")}</th><th>{t("pay.first_month")}</th></tr></thead>
            <tbody>{loans.map((l) => (<tr key={l.id}><td>{pick(locale, l.name, l.name_ar)}</td><td>{t(`pay.loan.${l.kind}` as Key)}</td><td className="num">{money(l.principal_minor)}</td><td className="num">{money(l.instalment_minor)}</td><td className="num">{money(l.remaining_minor)}</td><td className="num">{l.first_period}</td></tr>))}</tbody></table>)}
        {runner && (
          <form action={addLoan} className="space-y-3 border-t border-wash pt-4">
            <Grid cols={4}>
              <Field label={t("common.employee")}><select name="employee">{emps.map((e) => <option key={e.id} value={e.id}>{pick(locale, e.name, e.name_ar)} ({e.code})</option>)}</select></Field>
              <Field label={t("common.type")}><select name="kind"><option value="advance">{t("pay.loan.advance")}</option><option value="loan">{t("pay.loan.loan")}</option></select></Field>
              <Field label={t("pay.principal")}><input name="principal" inputMode="decimal" required /></Field>
              <Field label={t("pay.instalment")}><input name="instalment" inputMode="decimal" required /></Field>
              <Field label={t("pay.first_month")}><input type="month" name="first" defaultValue={today().slice(0, 7)} required /></Field>
              <Field label={t("common.notes")}><input name="note" /></Field>
            </Grid>
            <Button>{t("pay.add_loan")}</Button>
          </form>
        )}
      </Card>
    </div>
  );
}
