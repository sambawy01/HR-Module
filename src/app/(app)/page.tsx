import Link from "next/link";
import type { ReactNode } from "react";
import { approvableEmployees, requireUser, type User } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one, q, ymd } from "@/lib/db";
import { getT, pick, type Key, type T, type Locale } from "@/lib/i18n";
import { Badge, Bar, Card, Empty, Flash, PageHead, Stat, Stats } from "@/components/ui";
import { money } from "@/lib/format";
import { addDays, localTime } from "@/lib/time";
import { annualBalance, today } from "@/lib/hr/store";
import { surveyResults, type Question } from "@/lib/hr/performance";

type Ctx = { u: User; t: T; locale: Locale; day: string };
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mb-8"><h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-ink-2">{title}</h2>{children}</section>
);

/** Everyone with an employee record: their own day. */
async function MyDay({ u, t, locale, day }: Ctx) {
  const id = u.employeeId!;
  const [shift, punches, balance, slip, pol, surveys, courses, reqs] = await Promise.all([
    one<{ starts_at: Date; ends_at: Date; site: string }>("SELECT s.starts_at, s.ends_at, x.code AS site FROM shifts s JOIN sites x ON x.id = s.site_id WHERE s.employee_id = $1 AND s.day = $2 AND s.published", [id, day]),
    q<{ at: Date; direction: string }>("SELECT at, direction FROM punches WHERE employee_id = $1 AND at >= now() - interval '16 hours' AND verdict <> 'rejected' ORDER BY at", [id]),
    annualBalance(id, Number(day.slice(0, 4))),
    one<{ id: string; period: string; net_minor: string }>("SELECT id, period, net_minor FROM payslips WHERE employee_id = $1 AND published ORDER BY period DESC LIMIT 1", [id]),
    one<{ n: string }>(`SELECT count(*)::text AS n FROM policies p WHERE p.published AND p.requires_ack
                         AND NOT EXISTS (SELECT 1 FROM policy_acks a WHERE a.policy_id = p.id AND a.version = p.version AND a.employee_id = $1)`, [id]),
    one<{ n: string }>(`SELECT count(*)::text AS n FROM surveys s WHERE s.status = 'open' AND $2::date BETWEEN s.opens_on AND s.closes_on
                         AND NOT EXISTS (SELECT 1 FROM survey_participation p WHERE p.survey_id = s.id AND p.employee_id = $1)`, [id, day]),
    one<{ n: string; mandatory: string }>(`SELECT count(*) FILTER (WHERE e.status IN ('registered','in_progress'))::text AS n,
                         count(*) FILTER (WHERE c.mandatory AND e.status IN ('registered','in_progress'))::text AS mandatory
                         FROM enrollments e JOIN courses c ON c.id = e.course_id WHERE e.employee_id = $1`, [id]),
    one<{ n: string }>("SELECT count(*)::text AS n FROM hr_requests WHERE employee_id = $1 AND status IN ('open','in_progress')", [id]),
  ]);
  const appraisal = await one<{ id: string }>(
    "SELECT a.id FROM appraisals a JOIN appraisal_cycles c ON c.id = a.cycle_id WHERE a.employee_id = $1 AND a.status = 'self_review' AND c.status = 'open' LIMIT 1", [id]);
  // In when the last check-in of the past 16 hours was an "in" (devices that only say "auto": an odd count).
  const lastPunch = punches[punches.length - 1];
  const clockedIn = !!lastPunch && (lastPunch.direction === "in" || (lastPunch.direction === "auto" && punches.length % 2 === 1));
  const todo: { href: string; text: string }[] = [];
  if (Number(pol?.n)) todo.push({ href: "/policies", text: t("dash.todo_policies", { n: pol!.n }) });
  if (Number(surveys?.n)) todo.push({ href: "/surveys", text: t("dash.todo_surveys", { n: surveys!.n }) });
  if (appraisal) todo.push({ href: `/performance/appraisal/${appraisal.id}`, text: t("dash.todo_self_review") });
  if (Number(courses?.mandatory)) todo.push({ href: "/learning?view=mine", text: t("dash.todo_courses", { n: courses!.mandatory }) });
  const hm = (d: Date) => localTime(d);
  return (
    <Section title={t("dash.my_day")}>
      <Stats>
        <Stat label={t("dash.shift")} value={shift ? `${hm(shift.starts_at)}–${hm(shift.ends_at)}` : t("clock.no_shift")} hint={shift?.site} />
        <Stat label={t("dash.clock")} value={<Link href="/clock" className="text-accent">{clockedIn ? t("dash.clocked_in") : t("dash.clocked_out")}</Link>}
          hint={punches.length ? `${t("dash.last")} ${hm(punches[punches.length - 1].at)}` : undefined} tone={clockedIn ? "good" : undefined} />
        <Stat label={t("leave.balance")} value={balance} hint={t("leave.days")} />
        <Stat label={t("dash.last_payslip")} value={slip ? <Link className="text-accent" href={`/payslips/${slip.id}`}>{money(slip.net_minor)}</Link> : "–"} hint={slip?.period} />
        <Stat label={t("dash.open_requests")} value={reqs?.n ?? 0} />
      </Stats>
      {todo.length > 0 && <Card title={t("dash.todo")}><ul className="space-y-1 text-sm">{todo.map((x) => <li key={x.href}><Link className="text-accent" href={x.href}>{locale === "ar" ? "←" : "→"} {x.text}</Link></li>)}</ul></Card>}
      {todo.length === 0 && <p className="text-sm text-ink-2">✓ {t("dash.all_done")}</p>}
    </Section>
  );
}

/** Managers: their team today and what is waiting for them. */
async function TeamView({ u, t, locale, day }: Ctx) {
  const scope = await approvableEmployees(u);
  const ids = scope ?? (await q<{ id: string }>("SELECT id FROM employees WHERE status = 'active'")).map((r) => Number(r.id));
  const team = ids.filter((i) => i !== u.employeeId);
  const [att, leaves, punchesFlagged, apps, away] = await Promise.all([
    q<{ status: string; n: string; late: string }>(`SELECT status, count(*)::text AS n, count(*) FILTER (WHERE late_minutes > 0)::text AS late FROM attendance_days WHERE day = $1 AND employee_id = ANY($2) GROUP BY status`, [day, team]),
    one<{ n: string }>("SELECT count(*)::text AS n FROM leave_requests WHERE status = 'pending' AND employee_id = ANY($1)", [team]),
    one<{ n: string }>("SELECT count(*)::text AS n FROM punches WHERE verdict = 'flagged' AND reviewed_at IS NULL AND employee_id = ANY($1)", [team]),
    one<{ n: string }>(`SELECT count(*)::text AS n FROM appraisals a JOIN appraisal_cycles c ON c.id = a.cycle_id WHERE c.status = 'open' AND a.status = 'manager_review' AND a.employee_id = ANY($1)`, [team]),
    q<{ name: string; name_ar: string; code: string; starts_on: Date; ends_on: Date }>(
      `SELECT e.name, e.name_ar, r.leave_code AS code, r.starts_on, r.ends_on FROM leave_requests r JOIN employees e ON e.id = r.employee_id
        WHERE r.status = 'approved' AND r.employee_id = ANY($1) AND r.ends_on >= $2 AND r.starts_on <= $3 ORDER BY r.starts_on LIMIT 12`, [team, day, addDays(day, 7)]),
  ]);
  const n = (s: string) => Number(att.find((a) => a.status === s)?.n ?? 0);
  const late = att.reduce((s, a) => s + Number(a.late), 0);
  const waiting = [
    { href: "/leave?view=approvals", n: Number(leaves?.n), label: t("dash.wait_leave") },
    { href: "/attendance?view=flagged", n: Number(punchesFlagged?.n), label: t("dash.wait_punches") },
    { href: "/performance?view=team", n: Number(apps?.n), label: t("dash.wait_reviews") },
  ];
  return (
    <Section title={can(u.role, "dashboard.executive") ? t("dash.today_all") : t("dash.my_team")}>
      <Stats>
        <Stat label={t("dash.team_size")} value={team.length} />
        <Stat label={t("status.present")} value={n("present")} hint={`${pct(n("present"), team.length)}%`} tone="good" />
        <Stat label={t("status.absent")} value={n("absent")} tone={n("absent") ? "bad" : undefined} />
        <Stat label={t("dash.late")} value={late} tone={late ? "warn" : undefined} />
        <Stat label={t("status.leave")} value={n("leave")} />
      </Stats>
      <div className="grid gap-4 md:grid-cols-2">
        <Card title={t("dash.waiting")}>
          <ul className="space-y-2 text-sm">{waiting.map((w) => (
            <li key={w.href} className="flex justify-between"><Link className="text-accent" href={w.href}>{w.label}</Link><Badge tone={w.n ? "warn" : "plain"}>{w.n}</Badge></li>))}</ul>
        </Card>
        <Card title={t("dash.away_week")}>
          {away.length === 0 ? <Empty>{t("common.empty")}</Empty> : <ul className="space-y-1 text-sm">{away.map((a, i) => (
            <li key={i} className="flex justify-between"><span>{pick(locale, a.name, a.name_ar)}</span><span className="num text-xs text-ink-2">{ymd(a.starts_on)} – {ymd(a.ends_on)}</span></li>))}</ul>}
        </Card>
      </div>
    </Section>
  );
}

/** Executives and HR: the whole company. */
async function CompanyView({ u, t, locale, day }: Ctx) {
  const year = day.slice(0, 4);
  const [heads, depts, joiners, leavers, payroll, apps, survey, learn, pol, alerts, docs, reqs] = await Promise.all([
    one<{ n: string; female: string }>("SELECT count(*)::text AS n, count(*) FILTER (WHERE gender = 'female')::text AS female FROM employees WHERE status = 'active'"),
    q<{ name: string; name_ar: string; n: string; budget: string }>(
      `SELECT d.name, d.name_ar, count(e.id)::text AS n, (SELECT coalesce(sum(budget_headcount), 0) FROM jobs j WHERE j.department_id = d.id)::text AS budget
         FROM departments d LEFT JOIN employees e ON e.department_id = d.id AND e.status = 'active' WHERE d.active GROUP BY d.id ORDER BY count(e.id) DESC`),
    one<{ n: string }>("SELECT count(*)::text AS n FROM employees WHERE hire_date >= $1::date", [`${year}-01-01`]),
    one<{ n: string }>("SELECT count(*)::text AS n FROM employees WHERE termination_date >= $1::date", [`${year}-01-01`]),
    q<{ period: string; status: string; gross: string; net: string; cost: string; n: string }>(
      `SELECT p.period, p.status, coalesce(sum(s.gross_minor), 0)::text AS gross, coalesce(sum(s.net_minor), 0)::text AS net,
              coalesce(sum(s.employer_cost_minor), 0)::text AS cost, count(s.id)::text AS n
         FROM payroll_periods p LEFT JOIN payslips s ON s.period = p.period GROUP BY p.period ORDER BY p.period DESC LIMIT 6`),
    one<{ n: string; done: string; avg: string | null; name: string; name_ar: string }>(
      `SELECT count(a.id)::text AS n, count(a.id) FILTER (WHERE a.status = 'completed')::text AS done, avg(a.overall_score)::text AS avg, c.name, c.name_ar
         FROM appraisal_cycles c LEFT JOIN appraisals a ON a.cycle_id = c.id WHERE c.status IN ('open','closed') GROUP BY c.id ORDER BY c.period_end DESC LIMIT 1`),
    one<{ id: string; title: string; title_ar: string; questions: Question[] }>("SELECT id, title, title_ar, questions FROM surveys WHERE status IN ('open','closed') AND kind = 'engagement' ORDER BY closes_on DESC LIMIT 1"),
    one<{ n: string; done: string }>("SELECT count(*)::text AS n, count(*) FILTER (WHERE e.status = 'completed')::text AS done FROM enrollments e JOIN courses c ON c.id = e.course_id WHERE c.mandatory AND e.status <> 'withdrawn'"),
    one<{ need: string; have: string }>(`SELECT (SELECT count(*) FROM policies WHERE published AND requires_ack) * (SELECT count(*) FROM employees WHERE status = 'active') AS need,
              (SELECT count(*) FROM policy_acks a JOIN policies p ON p.id = a.policy_id AND p.version = a.version AND p.published AND p.requires_ack
                 JOIN employees e ON e.id = a.employee_id AND e.status = 'active') AS have`),
    q<{ id: string; name: string; name_ar: string; kind: string; due: Date }>(
      `SELECT e.id, e.name, e.name_ar, x.kind, x.due FROM employees e
         JOIN LATERAL (SELECT c.* FROM contracts c WHERE c.employee_id = e.id AND c.starts_on <= $1 ORDER BY c.starts_on DESC LIMIT 1) c ON TRUE
         CROSS JOIN LATERAL (VALUES ('probation_ending', c.probation_ends_on, $2::date), ('contract_ending', c.ends_on, $3::date)) AS x(kind, due, until)
        WHERE e.status = 'active' AND x.due BETWEEN $1 AND x.until ORDER BY x.due LIMIT 10`, [day, addDays(day, 14), addDays(day, 30)]),
    one<{ n: string }>(`SELECT count(DISTINCT e.id)::text AS n FROM employees e CROSS JOIN document_types t
                         WHERE e.status = 'active' AND t.required AND (t.code <> 'military_status' OR e.gender IS DISTINCT FROM 'female') AND NOT EXISTS (SELECT 1 FROM employee_documents d WHERE d.employee_id = e.id AND d.doc_type = t.code)`),
    one<{ n: string; old: string }>("SELECT count(*)::text AS n, count(*) FILTER (WHERE created_at < now() - interval '3 days')::text AS old FROM hr_requests WHERE status IN ('open','in_progress')"),
  ]);
  let enps: number | undefined;
  if (survey) {
    const rows = await q<{ answers: Record<string, unknown> }>("SELECT answers FROM survey_responses WHERE survey_id = $1", [survey.id]);
    enps = surveyResults(survey.questions, rows.map((r) => r.answers))?.find((r) => r.type === "enps")?.enps;
  }
  const headcount = Number(heads?.n ?? 0);
  const turnover = headcount ? Math.round((Number(leavers?.n) / headcount) * 1000) / 10 : 0;
  const maxDept = Math.max(1, ...depts.map((d) => Math.max(Number(d.n), Number(d.budget))));
  const last = payroll.find((p) => Number(p.n) > 0);
  const seePay = can(u.role, "payroll.view") || can(u.role, "payroll.run");
  return (
    <Section title={t("dash.company")}>
      <Stats>
        <Stat label={t("people.headcount")} value={headcount} hint={`${pct(Number(heads?.female), headcount)}% ${t("dash.female")}`} />
        <Stat label={t("dash.joiners")} value={joiners?.n ?? 0} hint={year} />
        <Stat label={t("dash.turnover")} value={`${turnover}%`} hint={`${leavers?.n ?? 0} ${t("dash.leavers")}`} tone={turnover > 15 ? "warn" : undefined} />
        {seePay && last && <Stat label={t("dash.payroll_cost")} value={money(last.cost)} hint={last.period} />}
        {enps !== undefined && <Stat label="eNPS" value={enps} tone={enps >= 20 ? "good" : enps < 0 ? "bad" : undefined} hint={survey ? pick(locale, survey.title, survey.title_ar) : undefined} />}
      </Stats>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t("dash.by_department")}>
          {depts.length === 0 ? <Empty>{t("common.empty")}</Empty> : <table><tbody>{depts.map((d, i) => (
            <tr key={i}><td>{pick(locale, d.name, d.name_ar)}</td><td className="w-1/2"><Bar value={Number(d.n)} max={maxDept} /></td>
              <td className="num">{d.n}{Number(d.budget) ? ` / ${d.budget}` : ""}</td></tr>))}</tbody></table>}
          <p className="mt-2 text-xs text-ink-2">{t("dash.budget_hint")}</p>
        </Card>
        <Card title={t("dash.programmes")}>
          <div className="space-y-3 text-sm">
            {apps && <div><div className="flex justify-between"><span>{t("dash.appraisals")} · {pick(locale, apps.name, apps.name_ar)}</span><span className="num">{apps.done}/{apps.n}</span></div><Bar value={pct(Number(apps.done), Number(apps.n))} /></div>}
            <div><div className="flex justify-between"><span>{t("dash.mandatory_training")}</span><span className="num">{learn?.done ?? 0}/{learn?.n ?? 0}</span></div><Bar value={pct(Number(learn?.done), Number(learn?.n))} /></div>
            <div><div className="flex justify-between"><span>{t("dash.policy_acks")}</span><span className="num">{pct(Number(pol?.have), Number(pol?.need))}%</span></div><Bar value={pct(Number(pol?.have), Number(pol?.need))} /></div>
            {apps?.avg && <p className="text-xs text-ink-2">{t("perf.avg_score")}: {Number(apps.avg).toFixed(1)}</p>}
          </div>
        </Card>
        {can(u.role, "people.edit") && (
          <Card title={t("dash.hr_watch")}>
            <ul className="space-y-1 text-sm">
              <li className="flex justify-between"><Link className="text-accent" href="/requests?view=queue">{t("dash.open_requests")}</Link><span><Badge tone={Number(reqs?.old) ? "warn" : "plain"}>{reqs?.n ?? 0}</Badge>{Number(reqs?.old) > 0 && <span className="ms-1 text-xs text-warn">{t("dash.older_3d", { n: reqs!.old })}</span>}</span></li>
              <li className="flex justify-between"><Link className="text-accent" href="/people">{t("people.docs_missing")}</Link><Badge tone={Number(docs?.n) ? "warn" : "good"}>{docs?.n ?? 0}</Badge></li>
            </ul>
            {alerts.length > 0 && <table className="mt-3"><tbody>{alerts.map((a, i) => (
              <tr key={i}><td><Link className="text-accent" href={`/people/${a.id}?tab=contract`}>{pick(locale, a.name, a.name_ar)}</Link></td><td><Badge tone="warn">{t(`contract.alert.${a.kind}` as Key, { day: ymd(a.due) })}</Badge></td></tr>))}</tbody></table>}
          </Card>)}
        {seePay && payroll.length > 0 && (
          <Card title={t("nav.payroll")}>
            <table><thead><tr><th>{t("pay.period")}</th><th>{t("common.status")}</th><th>{t("pay.gross")}</th><th>{t("pay.net")}</th><th>{t("pay.employer_cost")}</th></tr></thead>
              <tbody>{payroll.map((p) => (
                <tr key={p.period}><td><Link className="text-accent" href={`/payroll/${p.period}`}>{p.period}</Link></td><td><Badge tone={p.status === "paid" ? "good" : p.status === "approved" ? "info" : "warn"}>{t(`pay.status.${p.status}` as Key)}</Badge></td>
                  <td className="num">{money(p.gross)}</td><td className="num">{money(p.net)}</td><td className="num">{money(p.cost)}</td></tr>))}</tbody></table>
          </Card>)}
      </div>
    </Section>
  );
}

/** Finance without the people dashboards: payroll status, loans, letters waiting. */
async function FinanceView({ t }: Ctx) {
  const [runs, loans, reqs] = await Promise.all([
    q<{ period: string; status: string; cost: string; usali_sent_at: Date | null }>(
      `SELECT p.period, p.status, p.usali_sent_at, coalesce(sum(s.employer_cost_minor), 0)::text AS cost FROM payroll_periods p
         LEFT JOIN payslips s ON s.period = p.period GROUP BY p.period ORDER BY p.period DESC LIMIT 6`),
    one<{ n: string; total: string }>("SELECT count(*)::text AS n, coalesce(sum(remaining_minor), 0)::text AS total FROM loans WHERE remaining_minor > 0"),
    one<{ n: string }>("SELECT count(*)::text AS n FROM hr_requests WHERE status IN ('open','in_progress') AND kind IN ('salary_certificate','salary_advance')"),
  ]);
  return (
    <Section title={t("dash.finance")}>
      <Stats>
        <Stat label={t("dash.loans_open")} value={loans?.n ?? 0} hint={money(loans?.total ?? 0)} />
        <Stat label={t("dash.pay_requests")} value={<Link className="text-accent" href="/requests?view=queue">{reqs?.n ?? 0}</Link>} />
      </Stats>
      <Card>
        {runs.length === 0 ? <Empty>{t("common.empty")}</Empty> : <table><thead><tr><th>{t("pay.period")}</th><th>{t("common.status")}</th><th>{t("pay.employer_cost")}</th><th>USALI-12</th></tr></thead>
          <tbody>{runs.map((r) => (
            <tr key={r.period}><td><Link className="text-accent" href={`/payroll/${r.period}`}>{r.period}</Link></td><td><Badge tone={r.status === "paid" ? "good" : "info"}>{t(`pay.status.${r.status}` as Key)}</Badge></td>
              <td className="num">{money(r.cost)}</td><td>{r.usali_sent_at ? <Badge tone="good">✓ {ymd(r.usali_sent_at)}</Badge> : "–"}</td></tr>))}</tbody></table>}
      </Card>
    </Section>
  );
}

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const ctx: Ctx = { u, t, locale, day: today() };
  const exec = can(u.role, "dashboard.executive");
  const hour = Number(localTime(new Date()).slice(0, 2));
  const greet = hour < 12 ? t("dash.morning") : hour < 18 ? t("dash.afternoon") : t("dash.evening");
  return (
    <div>
      <PageHead title={`${greet}، ${pick(locale, u.name, u.nameAr).split(" ")[0]}`.replace("، ", locale === "ar" ? "، " : ", ")} sub={`${t(`role.${u.role}` as Key)} · ${ctx.day}`} />
      <Flash err={sp.denied ? t("common.denied") : undefined} />
      {u.employeeId && <MyDay {...ctx} />}
      {exec && <CompanyView {...ctx} />}
      {can(u.role, "team.view") && <TeamView {...ctx} />}
      {u.role === "finance" && <FinanceView {...ctx} />}
    </div>
  );
}
