import Link from "next/link";
import { redirect } from "next/navigation";
import { audit, requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one, q } from "@/lib/db";
import { getT, hasKey, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, Empty, Field, Flash, Grid, PageHead, Stat, Stats, type Tone } from "@/components/ui";
import { money, str } from "@/lib/format";
import { approve, buildInputs, calculate, markPaid, sendToUsali, usaliConfigured } from "@/lib/payroll/run";
import { parseAmountToMinor } from "@/lib/payroll/money";
import { isPeriod } from "@/lib/time";

const TONE: Record<string, Tone> = { open: "plain", calculated: "warn", approved: "info", paid: "good" };
const AMOUNT_KINDS = ["bonus", "one_off_allowance", "penalty", "deduction"] as const;

function back(p: string, k: "msg" | "err", v: string) { return `/payroll/${p}?${k}=${encodeURIComponent(v)}`; }

async function act(fd: FormData) {
  "use server";
  const period = str(fd, "period"), op = str(fd, "op");
  if (!isPeriod(period)) redirect("/payroll");
  const u = await requireUser(op === "approve" ? "payroll.approve" : "payroll.run");
  let dest = back(period, "msg", "saved");
  try {
    if (op === "build") await buildInputs(period);
    if (op === "calculate") {
      const r = await calculate(period, u.id);
      if (r.errors.length) dest = back(period, "err", r.errors.map((e) => `#${e.employeeId}: ${e.message}`).join(" | ").slice(0, 600));
    }
    if (op === "approve") await approve(period, u.id);
    if (op === "paid") await markPaid(period);
    if (op === "usali") {
      const r = await sendToUsali(period);
      dest = r.failures.length ? back(period, "err", r.failures.join(" | ").slice(0, 600)) : back(period, "msg", `usali:${r.sent}`);
    }
    await audit(u.id, `payroll.${op}`, "period", period);
  } catch (e) {
    dest = back(period, "err", (e as Error).message);
  }
  redirect(dest);
}

async function addInput(fd: FormData) {
  "use server";
  const u = await requireUser("payroll.run");
  const period = str(fd, "period"), kind = str(fd, "kind");
  const st = await one<{ status: string }>("SELECT status FROM payroll_periods WHERE period = $1", [period]);
  if (!st || (st.status !== "open" && st.status !== "calculated") || !(AMOUNT_KINDS as readonly string[]).includes(kind)) redirect(back(period, "err", "period_locked"));
  let amount: bigint;
  try { amount = parseAmountToMinor(str(fd, "amount")); } catch { redirect(back(period, "err", "amount")); }
  const emp = Number(fd.get("employee"));
  await q(`INSERT INTO payroll_inputs (period, employee_id, kind, amount_minor, description, origin, source_ref) VALUES ($1,$2,$3,$4,$5,'manual',$6)`,
    [period, emp, kind, amount.toString(), str(fd, "description").slice(0, 200), `hr:${period}:${emp}:${kind}:m${Date.now()}`]);
  await q("UPDATE payroll_periods SET status = 'open' WHERE period = $1 AND status = 'calculated'", [period]);
  await audit(u.id, "payroll.input", "period", period, { emp, kind });
  redirect(back(period, "msg", "saved"));
}

async function removeInput(fd: FormData) {
  "use server";
  await requireUser("payroll.run");
  const period = str(fd, "period");
  await q(`DELETE FROM payroll_inputs i USING payroll_periods p WHERE i.id = $1 AND i.origin = 'manual' AND p.period = i.period AND p.status IN ('open','calculated')`, [Number(fd.get("id"))]);
  await q("UPDATE payroll_periods SET status = 'open' WHERE period = $1 AND status = 'calculated'", [period]);
  redirect(back(period, "msg", "saved"));
}

export default async function PeriodPage({ params, searchParams }: { params: Promise<{ period: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  if (!can(u.role, "payroll.run") && !can(u.role, "payroll.view")) redirect("/?denied=1");
  const { period } = await params;
  const sp = await searchParams;
  if (!isPeriod(period)) redirect("/payroll");
  const { t, locale } = await getT();
  const p = await one<{ status: string; built_at: Date | null; calculated_by: string | null; calculated_at: Date | null; approved_at: Date | null; usali_sent_at: Date | null; calc_name: string | null; appr_name: string | null }>(
    `SELECT p.*, c.name AS calc_name, a.name AS appr_name FROM payroll_periods p LEFT JOIN users c ON c.id = p.calculated_by LEFT JOIN users a ON a.id = p.approved_by WHERE p.period = $1`, [period]);
  if (!p) redirect("/payroll");
  const slips = await q<{ id: string; employee_id: string; code: string; name: string; name_ar: string; gross_minor: string; deductions_minor: string; net_minor: string; employer_cost_minor: string; warnings: string[] }>(
    "SELECT s.*, e.code, e.name, e.name_ar FROM payslips s JOIN employees e ON e.id = s.employee_id WHERE s.period = $1 ORDER BY e.name", [period]);
  const inputs = await q<{ id: string; name: string; name_ar: string; kind: string; quantity: string | null; amount_minor: string | null; description: string; origin: string; sent_at: Date | null }>(
    "SELECT i.*, e.name, e.name_ar FROM payroll_inputs i JOIN employees e ON e.id = i.employee_id WHERE i.period = $1 ORDER BY e.name, i.kind", [period]);
  const emps = await q<{ id: string; name: string; name_ar: string; code: string }>("SELECT id, name, name_ar, code FROM employees WHERE status <> 'left' ORDER BY name");
  const sum = (k: "gross_minor" | "deductions_minor" | "net_minor" | "employer_cost_minor") => slips.reduce((s, x) => s + BigInt(x[k]), BigInt(0));
  const runner = can(u.role, "payroll.run"), approver = can(u.role, "payroll.approve");
  const editable = p.status === "open" || p.status === "calculated";
  const msg = sp.msg?.startsWith("usali:") ? t("pay.usali_done", { n: sp.msg.slice(6) }) : sp.msg ? t("common.saved") : undefined;
  const errText = sp.err ? (hasKey(`pay.err.${sp.err}`) ? t(`pay.err.${sp.err}` as Key) : sp.err) : undefined;
  const opBtn = (op: string, label: string, kind: "primary" | "secondary" = "primary") => (
    <form action={act}><input type="hidden" name="period" value={period} /><input type="hidden" name="op" value={op} /><Button kind={kind}>{label}</Button></form>
  );
  return (
    <div>
      <PageHead title={`${t("nav.payroll")} ${period}`} sub={t(`pay.status.${p.status}` as Key)}
        actions={<>
          {runner && editable && opBtn("build", t("pay.build"), "secondary")}
          {runner && editable && opBtn("calculate", t("pay.calculate"))}
          {approver && p.status === "calculated" && Number(p.calculated_by) !== u.id && opBtn("approve", t("pay.approve"))}
          {runner && p.status === "approved" && opBtn("paid", t("pay.mark_paid"))}
          {runner && usaliConfigured() && (p.status === "approved" || p.status === "paid") && opBtn("usali", t("pay.send_usali"), "secondary")}
        </>} />
      <Flash msg={msg} err={errText} />
      <div className="mb-4 flex flex-wrap gap-2 text-xs text-ink-2">
        <Badge tone={TONE[p.status]}>{t(`pay.status.${p.status}` as Key)}</Badge>
        {p.calc_name && <span>{t("pay.calculated_by", { name: p.calc_name })}</span>}
        {p.appr_name && <span>· {t("pay.approved_by", { name: p.appr_name })}</span>}
        {p.status === "calculated" && Number(p.calculated_by) === u.id && <span className="text-warn">· {t("pay.needs_other")}</span>}
        {p.usali_sent_at && <span>· {t("pay.sent")}</span>}
        {!usaliConfigured() && <span>· {t("pay.usali_off")}</span>}
      </div>
      <Stats>
        <Stat label={t("pay.gross_total")} value={money(sum("gross_minor"))} />
        <Stat label={t("pay.deductions_total")} value={money(sum("deductions_minor"))} />
        <Stat label={t("pay.net_total")} value={money(sum("net_minor"))} tone="good" />
        <Stat label={t("pay.cost_total")} value={money(sum("employer_cost_minor"))} />
      </Stats>
      <Card title={t("pay.register")}>
        {slips.length === 0 ? <Empty>{t("pay.not_calculated")}</Empty> : (
          <div className="overflow-x-auto"><table>
            <thead><tr><th>{t("common.employee")}</th><th>{t("pay.gross")}</th><th>{t("pay.deductions")}</th><th>{t("pay.net")}</th><th>{t("pay.employer_cost")}</th><th /></tr></thead>
            <tbody>{slips.map((s) => (
              <tr key={s.id}><td>{pick(locale, s.name, s.name_ar)} <span className="text-xs text-ink-2">{s.code}</span>
                {s.warnings.length > 0 && <div className="text-xs text-warn">{s.warnings.join("; ")}</div>}</td>
                <td className="num">{money(s.gross_minor)}</td><td className="num">{money(s.deductions_minor)}</td><td className="num font-medium">{money(s.net_minor)}</td><td className="num">{money(s.employer_cost_minor)}</td>
                <td><Link className="text-accent" href={`/payslips/${s.id}`}>{t("pay.payslip")}</Link></td></tr>))}</tbody>
          </table></div>)}
      </Card>
      <Card title={t("pay.inputs")}>
        {inputs.length === 0 ? <Empty>{t("pay.no_inputs")}</Empty> : (
          <table className="mb-4"><thead><tr><th>{t("common.employee")}</th><th>{t("common.type")}</th><th>{t("pay.quantity")}</th><th>{t("common.amount")}</th><th>{t("common.description")}</th><th /></tr></thead>
            <tbody>{inputs.map((i) => (
              <tr key={i.id}><td>{pick(locale, i.name, i.name_ar)}</td><td>{t(`pay.kind.${i.kind}` as Key)}</td><td className="num">{i.quantity ?? "–"}</td><td className="num">{money(i.amount_minor)}</td><td className="text-xs">{i.description}</td>
                <td>{i.origin === "manual" && editable && runner && <form action={removeInput}><input type="hidden" name="id" value={i.id} /><input type="hidden" name="period" value={period} /><Button kind="secondary">×</Button></form>}</td></tr>))}</tbody></table>)}
        {runner && editable && (
          <form action={addInput} className="space-y-3 border-t border-wash pt-4">
            <input type="hidden" name="period" value={period} />
            <Grid cols={4}>
              <Field label={t("common.employee")}><select name="employee">{emps.map((e) => <option key={e.id} value={e.id}>{pick(locale, e.name, e.name_ar)} ({e.code})</option>)}</select></Field>
              <Field label={t("common.type")}><select name="kind">{AMOUNT_KINDS.map((k) => <option key={k} value={k}>{t(`pay.kind.${k}` as Key)}</option>)}</select></Field>
              <Field label={t("common.amount")}><input name="amount" inputMode="decimal" required /></Field>
              <Field label={t("common.description")}><input name="description" /></Field>
            </Grid>
            <Button>{t("pay.add_input")}</Button>
          </form>)}
      </Card>
    </div>
  );
}
