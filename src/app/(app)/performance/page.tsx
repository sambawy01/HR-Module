import Link from "next/link";
import { redirect } from "next/navigation";
import { approvableEmployees, audit, canActOn, requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one, q, tx, ymd } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Bar, Button, Card, Empty, Field, Flash, Grid, PageHead, Tabs, type Tone } from "@/components/ui";
import { n2, str } from "@/lib/format";
import { objectiveProgress } from "@/lib/hr/performance";
import { isDay } from "@/lib/time";

const OBJ_TONE: Record<string, Tone> = { active: "info", achieved: "good", missed: "bad", cancelled: "plain" };
const APP_TONE: Record<string, Tone> = { self_review: "warn", manager_review: "info", completed: "good" };

const DEFAULT_COMPETENCIES = [
  { code: "quality", name: "Quality of work", name_ar: "جودة العمل", weight: 20 },
  { code: "productivity", name: "Productivity", name_ar: "الإنتاجية", weight: 20 },
  { code: "teamwork", name: "Teamwork", name_ar: "العمل الجماعي", weight: 20 },
  { code: "communication", name: "Communication", name_ar: "التواصل", weight: 20 },
  { code: "discipline", name: "Attendance & discipline", name_ar: "الانضباط والالتزام", weight: 20 },
];

async function addObjective(fd: FormData) {
  "use server";
  const u = await requireUser();
  const emp = Number(fd.get("employee") || u.employeeId);
  if (!emp || !(await canActOn(u, emp)) || (emp !== u.employeeId && !can(u.role, "performance.team"))) redirect("/performance?err=1");
  const target = Number(fd.get("target")), baseline = Number(fd.get("baseline") || 0), weight = Number(fd.get("weight") || 20);
  if (!Number.isFinite(target) || target === baseline || !(weight >= 1 && weight <= 100) || str(fd, "title").length < 3) redirect("/performance?err=1");
  const cycle = fd.get("cycle") ? Number(fd.get("cycle")) : null;
  const due = str(fd, "due");
  await q(`INSERT INTO objectives (employee_id, cycle_id, title, description, unit, direction, baseline, target, current, weight, due_on, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$7,$9,$10,$11)`,
    [emp, cycle, str(fd, "title").slice(0, 200), str(fd, "description"), str(fd, "unit") || "%", target < baseline ? "lower" : "higher", baseline, target, weight, isDay(due) ? due : null, u.id]);
  await audit(u.id, "objective.add", "employee", emp);
  redirect(`/performance?view=${emp === u.employeeId ? "mine" : "team"}&msg=1`);
}

async function updateObjective(fd: FormData) {
  "use server";
  const u = await requireUser();
  const id = Number(fd.get("id"));
  const o = await one<{ employee_id: string; target: string; baseline: string }>("SELECT employee_id, target, baseline FROM objectives WHERE id = $1", [id]);
  if (!o || !(await canActOn(u, Number(o.employee_id)))) redirect("/performance?err=1");
  const value = Number(fd.get("value"));
  if (!Number.isFinite(value)) redirect("/performance?err=1");
  const status = str(fd, "status");
  await tx(async (c) => {
    await c.query("UPDATE objectives SET current = $2, status = CASE WHEN $3 IN ('active','achieved','missed','cancelled') THEN $3 ELSE status END WHERE id = $1", [id, value, status]);
    await c.query("INSERT INTO objective_updates (objective_id, value, note, by_user) VALUES ($1,$2,$3,$4)", [id, value, str(fd, "note"), u.id]);
  });
  redirect(`/performance?view=${str(fd, "back") || "mine"}&msg=1`);
}

async function createCycle(fd: FormData) {
  "use server";
  const u = await requireUser("performance.manage");
  const [ps, pe, sd, md] = ["start", "end", "self_due", "manager_due"].map((k) => str(fd, k));
  if (![ps, pe, sd, md].every(isDay) || pe < ps || md < sd) redirect("/performance?view=cycles&err=1");
  await q(`INSERT INTO appraisal_cycles (name, name_ar, kind, period_start, period_end, self_due, manager_due, objectives_weight, competencies, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [str(fd, "name"), str(fd, "name_ar"), str(fd, "kind") === "annual" ? "annual" : "mid_year", ps, pe, sd, md, Number(fd.get("obj_weight") || 60), JSON.stringify(DEFAULT_COMPETENCIES), u.id]);
  redirect("/performance?view=cycles&msg=1");
}

async function cycleState(fd: FormData) {
  "use server";
  const u = await requireUser("performance.manage");
  const id = Number(fd.get("id")), to = str(fd, "to");
  await tx(async (c) => {
    if (to === "open") {
      await c.query("UPDATE appraisal_cycles SET status = 'open' WHERE id = $1 AND status = 'draft'", [id]);
      await c.query(`INSERT INTO appraisals (cycle_id, employee_id, reviewer_id) SELECT $1, id, manager_id FROM employees WHERE status = 'active'
                     ON CONFLICT (cycle_id, employee_id) DO NOTHING`, [id]);
    }
    if (to === "closed") await c.query("UPDATE appraisal_cycles SET status = 'closed' WHERE id = $1 AND status = 'open'", [id]);
  });
  await audit(u.id, `cycle.${to}`, "appraisal_cycle", id);
  redirect("/performance?view=cycles&msg=1");
}

type ObjRow = { id: string; employee_id: string; name?: string; name_ar?: string; title: string; unit: string; baseline: string; target: string; current: string; weight: number; due_on: Date | null; status: string; direction: "higher" | "lower" };

function ObjectiveTable({ rows, t, locale, back, showName }: { rows: ObjRow[]; t: (k: Key, v?: Record<string, string | number>) => string; locale: "en" | "ar"; back: string; showName?: boolean }) {
  if (!rows.length) return <Empty>{t("perf.no_objectives")}</Empty>;
  return (
    <div className="overflow-x-auto"><table>
      <thead><tr>{showName && <th>{t("common.employee")}</th>}<th>{t("perf.objective")}</th><th>{t("perf.target")}</th><th>{t("perf.current")}</th><th className="w-40">{t("common.progress")}</th><th>{t("common.weight")}</th><th>{t("perf.update")}</th></tr></thead>
      <tbody>{rows.map((o) => {
        const pct = objectiveProgress({ baseline: Number(o.baseline), target: Number(o.target), current: Number(o.current), direction: o.direction, weight: o.weight });
        return (
          <tr key={o.id}>
            {showName && <td>{pick(locale, o.name ?? "", o.name_ar)}</td>}
            <td><div className="font-medium">{o.title}</div><div className="text-xs text-ink-2">{o.due_on ? ymd(o.due_on) : ""} <Badge tone={OBJ_TONE[o.status]}>{t(`perf.status.${o.status}` as Key)}</Badge></div></td>
            <td className="num">{n2(o.target)} {o.unit}</td><td className="num">{n2(o.current)} {o.unit}</td>
            <td><Bar value={Math.min(100, pct)} /><span className="num text-xs">{pct}%</span></td><td className="num">{o.weight}%</td>
            <td><form action={updateObjective} className="flex gap-1"><input type="hidden" name="id" value={o.id} /><input type="hidden" name="back" value={back} />
              <input name="value" type="number" step="any" defaultValue={Number(o.current)} className="w-24" />
              <select name="status" defaultValue={o.status} className="w-28 text-xs">{["active", "achieved", "missed", "cancelled"].map((s) => <option key={s} value={s}>{t(`perf.status.${s}` as Key)}</option>)}</select>
              <Button kind="secondary">{t("common.save")}</Button></form></td>
          </tr>);
      })}</tbody>
    </table></div>
  );
}

export default async function PerformancePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const team = can(u.role, "performance.team"), hr = can(u.role, "performance.manage");
  const view = sp.view ?? (u.employeeId ? "mine" : team ? "team" : "cycles");
  const tabs = [
    ...(u.employeeId ? [{ key: "mine", href: "/performance?view=mine", label: t("perf.tab_mine") }] : []),
    ...(team ? [{ key: "team", href: "/performance?view=team", label: t("perf.tab_team") }] : []),
    ...(hr || team ? [{ key: "cycles", href: "/performance?view=cycles", label: t("perf.tab_cycles") }] : []),
  ];
  const flash = <Flash msg={sp.msg ? t("common.saved") : undefined} err={sp.err ? t("perf.err") : undefined} />;
  const openCycles = await q<{ id: string; name: string; name_ar: string }>("SELECT id, name, name_ar FROM appraisal_cycles WHERE status = 'open' ORDER BY period_end DESC");
  const objForm = (emps: { id: string; name: string; name_ar: string }[] | null) => (
    <form action={addObjective} className="space-y-3 border-t border-wash pt-4">
      <Grid cols={4}>
        {emps && <Field label={t("common.employee")}><select name="employee">{emps.map((e) => <option key={e.id} value={e.id}>{pick(locale, e.name, e.name_ar)}</option>)}</select></Field>}
        <Field label={t("perf.objective")} className={emps ? "" : "md:col-span-2"}><input name="title" required minLength={3} /></Field>
        <Field label={t("perf.unit")}><input name="unit" defaultValue="%" /></Field>
        <Field label={t("perf.baseline")}><input name="baseline" type="number" step="any" defaultValue={0} /></Field>
        <Field label={t("perf.target")}><input name="target" type="number" step="any" required /></Field>
        <Field label={t("common.weight")}><input name="weight" type="number" min={1} max={100} defaultValue={20} /></Field>
        <Field label={t("perf.due")}><input name="due" type="date" /></Field>
        <Field label={t("perf.cycle")}><select name="cycle"><option value="">—</option>{openCycles.map((c) => <option key={c.id} value={c.id}>{pick(locale, c.name, c.name_ar)}</option>)}</select></Field>
      </Grid>
      <p className="text-xs text-ink-2">{t("perf.lower_hint")}</p>
      <Button>{t("perf.add_objective")}</Button>
    </form>
  );

  if (view === "mine" && u.employeeId) {
    const objs = await q<ObjRow>("SELECT * FROM objectives WHERE employee_id = $1 AND status <> 'cancelled' ORDER BY status, due_on NULLS LAST", [u.employeeId]);
    const apps = await q<{ id: string; status: string; overall_score: string | null; overall_rating: string | null; name: string; name_ar: string; kind: string; self_due: Date; cstatus: string }>(
      `SELECT a.id, a.status, a.overall_score, a.overall_rating, c.name, c.name_ar, c.kind, c.self_due, c.status AS cstatus
         FROM appraisals a JOIN appraisal_cycles c ON c.id = a.cycle_id WHERE a.employee_id = $1 ORDER BY c.period_end DESC`, [u.employeeId]);
    return (
      <div>
        <PageHead title={t("nav.performance")} />
        <Tabs items={tabs} active="mine" />
        {flash}
        <Card title={t("perf.my_appraisals")}>
          {apps.length === 0 ? <Empty>{t("perf.no_appraisals")}</Empty> : (
            <table><thead><tr><th>{t("perf.cycle")}</th><th>{t("common.status")}</th><th>{t("common.score")}</th><th /></tr></thead>
              <tbody>{apps.map((a) => (
                <tr key={a.id}><td>{pick(locale, a.name, a.name_ar)} <span className="text-xs text-ink-2">{t(`perf.kind.${a.kind}` as Key)}</span></td>
                  <td><Badge tone={APP_TONE[a.status]}>{t(`perf.app.${a.status}` as Key)}</Badge></td>
                  <td className="num">{a.overall_score ? `${n2(a.overall_score)} · ${t(`perf.rating.${a.overall_rating}` as Key)}` : "–"}</td>
                  <td><Link className="text-accent" href={`/performance/appraisal/${a.id}`}>{a.status === "self_review" && a.cstatus === "open" ? t("perf.do_self") : t("common.view")}</Link></td></tr>))}</tbody></table>)}
        </Card>
        <Card title={t("perf.my_objectives")}>
          <ObjectiveTable rows={objs} t={t} locale={locale} back="mine" />
          {objForm(null)}
        </Card>
      </div>
    );
  }

  if (view === "team" && team) {
    const scope = await approvableEmployees(u);
    const emps = await q<{ id: string; name: string; name_ar: string }>("SELECT id, name, name_ar FROM employees WHERE status = 'active' AND ($1::bigint[] IS NULL OR id = ANY($1)) AND id IS DISTINCT FROM $2 ORDER BY name", [scope, u.employeeId]);
    const ids = emps.map((e) => Number(e.id));
    const objs = await q<ObjRow>("SELECT o.*, e.name, e.name_ar FROM objectives o JOIN employees e ON e.id = o.employee_id WHERE o.employee_id = ANY($1) AND o.status <> 'cancelled' ORDER BY e.name, o.due_on", [ids]);
    const apps = await q<{ id: string; status: string; name: string; name_ar: string; cname: string; cname_ar: string; overall_score: string | null }>(
      `SELECT a.id, a.status, e.name, e.name_ar, c.name AS cname, c.name_ar AS cname_ar, a.overall_score FROM appraisals a
         JOIN employees e ON e.id = a.employee_id JOIN appraisal_cycles c ON c.id = a.cycle_id
        WHERE a.employee_id = ANY($1) AND c.status = 'open' ORDER BY a.status DESC, e.name`, [ids]);
    return (
      <div>
        <PageHead title={t("nav.performance")} sub={t("perf.team_sub")} />
        <Tabs items={tabs} active="team" />
        {flash}
        <Card title={t("perf.team_appraisals")}>
          {apps.length === 0 ? <Empty>{t("perf.no_appraisals")}</Empty> : (
            <table><thead><tr><th>{t("common.employee")}</th><th>{t("perf.cycle")}</th><th>{t("common.status")}</th><th>{t("common.score")}</th><th /></tr></thead>
              <tbody>{apps.map((a) => (
                <tr key={a.id}><td>{pick(locale, a.name, a.name_ar)}</td><td>{pick(locale, a.cname, a.cname_ar)}</td><td><Badge tone={APP_TONE[a.status]}>{t(`perf.app.${a.status}` as Key)}</Badge></td>
                  <td className="num">{a.overall_score ? n2(a.overall_score) : "–"}</td><td><Link className="text-accent" href={`/performance/appraisal/${a.id}`}>{a.status === "manager_review" ? t("perf.do_review") : t("common.view")}</Link></td></tr>))}</tbody></table>)}
        </Card>
        <Card title={t("perf.team_objectives")}>
          <ObjectiveTable rows={objs} t={t} locale={locale} back="team" showName />
          {objForm(emps)}
        </Card>
      </div>
    );
  }

  const cycles = await q<{ id: string; name: string; name_ar: string; kind: string; period_start: Date; period_end: Date; self_due: Date; manager_due: Date; status: string; n: string; done: string; avg: string | null }>(
    `SELECT c.*, count(a.id)::text AS n, count(a.id) FILTER (WHERE a.status = 'completed')::text AS done, avg(a.overall_score)::text AS avg
       FROM appraisal_cycles c LEFT JOIN appraisals a ON a.cycle_id = c.id GROUP BY c.id ORDER BY c.period_end DESC`);
  return (
    <div>
      <PageHead title={t("nav.performance")} sub={t("perf.cycles_sub")} />
      <Tabs items={tabs} active="cycles" />
      {flash}
      <Card>
        {cycles.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
          <table><thead><tr><th>{t("perf.cycle")}</th><th>{t("common.from")} – {t("common.to")}</th><th>{t("perf.deadlines")}</th><th>{t("common.progress")}</th><th>{t("perf.avg_score")}</th><th>{t("common.status")}</th><th /></tr></thead>
            <tbody>{cycles.map((c) => (
              <tr key={c.id}><td>{pick(locale, c.name, c.name_ar)}<div className="text-xs text-ink-2">{t(`perf.kind.${c.kind}` as Key)}</div></td>
                <td className="num text-xs">{ymd(c.period_start)} – {ymd(c.period_end)}</td>
                <td className="num text-xs">{t("perf.self")}: {ymd(c.self_due)}<br />{t("common.manager")}: {ymd(c.manager_due)}</td>
                <td className="num">{c.done} / {c.n}</td><td className="num">{c.avg ? n2(c.avg) : "–"}</td>
                <td><Badge tone={c.status === "open" ? "info" : c.status === "closed" ? "plain" : "warn"}>{t(`common.${c.status}` as Key)}</Badge></td>
                <td>{hr && c.status !== "closed" && <form action={cycleState}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="to" value={c.status === "draft" ? "open" : "closed"} /><Button kind="secondary">{c.status === "draft" ? t("perf.launch") : t("common.close")}</Button></form>}</td></tr>))}</tbody></table>)}
      </Card>
      {hr && (
        <Card title={t("perf.new_cycle")}>
          <form action={createCycle} className="space-y-3">
            <Grid cols={4}>
              <Field label={t("common.name")}><input name="name" required /></Field>
              <Field label={t("common.name_ar")}><input name="name_ar" dir="rtl" /></Field>
              <Field label={t("common.type")}><select name="kind"><option value="mid_year">{t("perf.kind.mid_year")}</option><option value="annual">{t("perf.kind.annual")}</option></select></Field>
              <Field label={t("perf.obj_weight")}><input name="obj_weight" type="number" min={0} max={100} defaultValue={60} /></Field>
              <Field label={t("common.from")}><input type="date" name="start" required /></Field>
              <Field label={t("common.to")}><input type="date" name="end" required /></Field>
              <Field label={t("perf.self_due")}><input type="date" name="self_due" required /></Field>
              <Field label={t("perf.manager_due")}><input type="date" name="manager_due" required /></Field>
            </Grid>
            <p className="text-xs text-ink-2">{t("perf.competencies_hint")}</p>
            <Button>{t("common.add")}</Button>
          </form>
        </Card>)}
    </div>
  );
}
