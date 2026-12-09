import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { audit, canActOn, requireUser, type User } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one, q } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, Field, Flash, PageHead, Stat, Stats } from "@/components/ui";
import { n2, str } from "@/lib/format";
import { competencyScore, objectiveProgress, objectivesScore, overall, type Competency } from "@/lib/hr/performance";

type Appraisal = {
  id: string; cycle_id: string; employee_id: string; reviewer_id: string | null; status: string;
  self_ratings: Record<string, number>; self_comment: string; manager_ratings: Record<string, number>; manager_comment: string;
  objectives_score: string | null; competency_score: string | null; overall_score: string | null; overall_rating: string | null;
  name: string; name_ar: string; cname: string; cname_ar: string; kind: string; cstatus: string;
  period_start: Date; period_end: Date; objectives_weight: number; competencies: Competency[];
};

async function load(id: number) {
  return one<Appraisal>(
    `SELECT a.*, e.name, e.name_ar, c.name AS cname, c.name_ar AS cname_ar, c.kind, c.status AS cstatus,
            c.period_start, c.period_end, c.objectives_weight, c.competencies
       FROM appraisals a JOIN employees e ON e.id = a.employee_id JOIN appraisal_cycles c ON c.id = a.cycle_id WHERE a.id = $1`, [id]);
}

/** The employee, or a reviewer: the named reviewer, someone above them, or HR. */
async function roleOn(u: User, a: Appraisal): Promise<"self" | "reviewer" | null> {
  if (u.employeeId === Number(a.employee_id)) return "self";
  if (can(u.role, "performance.manage")) return "reviewer";
  if (can(u.role, "performance.team") && (await canActOn(u, Number(a.employee_id)))) return "reviewer";
  return null;
}

function objectivesFor(a: Appraisal) {
  return q<{ title: string; unit: string; baseline: string; target: string; current: string; weight: number; direction: "higher" | "lower"; status: string }>(
    `SELECT title, unit, baseline, target, current, weight, direction, status FROM objectives
      WHERE employee_id = $1 AND status <> 'cancelled'
        AND (cycle_id = $2 OR (cycle_id IS NULL AND (due_on IS NULL OR due_on BETWEEN $3 AND $4)))
      ORDER BY weight DESC`, [a.employee_id, a.cycle_id, a.period_start, a.period_end]);
}

function ratingsFrom(fd: FormData, comps: Competency[]) {
  const r: Record<string, number> = {};
  for (const c of comps) { const v = Number(fd.get(`r_${c.code}`)); if (Number.isInteger(v) && v >= 1 && v <= 5) r[c.code] = v; }
  return r;
}

async function submit(fd: FormData) {
  "use server";
  const u = await requireUser();
  const id = Number(fd.get("id"));
  const a = await load(id);
  if (!a || a.cstatus !== "open") redirect(`/performance/appraisal/${id}?err=1`);
  const who = await roleOn(u, a);
  const ratings = ratingsFrom(fd, a.competencies);
  if (Object.keys(ratings).length !== a.competencies.length) redirect(`/performance/appraisal/${id}?err=1`);
  if (who === "self" && a.status === "self_review") {
    await q("UPDATE appraisals SET self_ratings = $2, self_comment = $3, self_submitted_at = now(), status = 'manager_review' WHERE id = $1",
      [id, JSON.stringify(ratings), str(fd, "comment").slice(0, 4000)]);
  } else if (who === "reviewer" && a.status !== "completed") {
    const objs = await objectivesFor(a);
    const os = objectivesScore(objs.map((o) => ({ baseline: Number(o.baseline), target: Number(o.target), current: Number(o.current), direction: o.direction, weight: o.weight })));
    const cs = competencyScore(a.competencies, ratings);
    const res = overall(os, cs, a.objectives_weight);
    await q(`UPDATE appraisals SET manager_ratings = $2, manager_comment = $3, objectives_score = $4, competency_score = $5,
               overall_score = $6, overall_rating = $7, status = 'completed', completed_at = now(), reviewer_id = COALESCE(reviewer_id, $8) WHERE id = $1`,
      [id, JSON.stringify(ratings), str(fd, "comment").slice(0, 4000), os, cs, res?.score ?? null, res?.rating ?? null, u.employeeId]);
  } else redirect(`/performance/appraisal/${id}?err=1`);
  await audit(u.id, `appraisal.${who}`, "appraisal", id);
  redirect(`/performance/appraisal/${id}?msg=1`);
}

export default async function AppraisalPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const id = Number((await params).id);
  const sp = await searchParams;
  const a = Number.isSafeInteger(id) ? await load(id) : null;
  if (!a) notFound();
  const who = await roleOn(u, a);
  if (!who) redirect("/performance");
  const objs = await objectivesFor(a);
  const open = a.cstatus === "open";
  const selfEditable = open && who === "self" && a.status === "self_review";
  const reviewEditable = open && who === "reviewer" && a.status !== "completed";
  const showSelf = who === "reviewer" || a.status !== "self_review";
  const showManager = a.status === "completed";
  const ratingInput = (c: Competency, current?: number) => (
    <div className="flex gap-2" role="radiogroup" aria-label={pick(locale, c.name, c.name_ar)}>
      {[1, 2, 3, 4, 5].map((v) => (
        <label key={v} className="flex items-center gap-1 text-sm"><input type="radio" name={`r_${c.code}`} value={v} defaultChecked={current === v} required />{v}</label>))}
    </div>);

  return (
    <div>
      <PageHead title={`${pick(locale, a.name, a.name_ar)} · ${pick(locale, a.cname, a.cname_ar)}`} sub={t(`perf.kind.${a.kind}` as Key)}
        actions={<Link href="/performance" className="text-accent text-sm"><span className="inline-block rtl:rotate-180">←</span> {t("nav.performance")}</Link>} />
      <Flash msg={sp.msg ? t("common.saved") : undefined} err={sp.err ? t("perf.err_ratings") : undefined} />
      <Stats>
        <Stat label={t("common.status")} value={<Badge tone={a.status === "completed" ? "good" : "warn"}>{t(`perf.app.${a.status}` as Key)}</Badge>} />
        <Stat label={t("perf.objectives_score")} value={a.objectives_score ? n2(a.objectives_score) : "–"} hint={`${a.objectives_weight}%`} />
        <Stat label={t("perf.competency_score")} value={a.competency_score ? n2(a.competency_score) : "–"} hint={`${100 - a.objectives_weight}%`} />
        <Stat label={t("perf.overall")} value={a.overall_score ? n2(a.overall_score) : "–"} hint={a.overall_rating ? t(`perf.rating.${a.overall_rating}` as Key) : undefined}
          tone={a.overall_rating === "outstanding" || a.overall_rating === "exceeds" ? "good" : a.overall_rating === "below" || a.overall_rating === "unsatisfactory" ? "bad" : undefined} />
      </Stats>

      <Card title={t("perf.my_objectives")}>
        {objs.length === 0 ? <p className="text-sm text-ink-2">{t("perf.no_objectives")}</p> : (
          <table><thead><tr><th>{t("perf.objective")}</th><th>{t("perf.target")}</th><th>{t("perf.current")}</th><th>{t("common.progress")}</th><th>{t("common.weight")}</th></tr></thead>
            <tbody>{objs.map((o, i) => (
              <tr key={i}><td>{o.title}</td><td className="num">{n2(o.target)} {o.unit}</td><td className="num">{n2(o.current)} {o.unit}</td>
                <td className="num">{objectiveProgress({ baseline: Number(o.baseline), target: Number(o.target), current: Number(o.current), direction: o.direction, weight: o.weight })}%</td>
                <td className="num">{o.weight}%</td></tr>))}</tbody></table>)}
      </Card>

      <Card title={t("perf.competencies")}>
        <form action={submit} className="space-y-4">
          <input type="hidden" name="id" value={a.id} />
          <p className="text-xs text-ink-2">{t("perf.scale_hint")}</p>
          <table>
            <thead><tr><th>{t("perf.competency")}</th><th>{t("common.weight")}</th>{showSelf && <th>{t("perf.self")}</th>}{(reviewEditable || showManager) && <th>{t("common.manager")}</th>}{selfEditable && <th>{t("perf.your_rating")}</th>}</tr></thead>
            <tbody>{a.competencies.map((c) => (
              <tr key={c.code}><td>{pick(locale, c.name, c.name_ar)}</td><td className="num">{c.weight}%</td>
                {showSelf && <td className="num">{a.self_ratings[c.code] ?? "–"}</td>}
                {reviewEditable && <td>{ratingInput(c, a.manager_ratings[c.code])}</td>}
                {!reviewEditable && showManager && <td className="num">{a.manager_ratings[c.code] ?? "–"}</td>}
                {selfEditable && <td>{ratingInput(c, a.self_ratings[c.code])}</td>}</tr>))}</tbody>
          </table>
          {showSelf && a.self_comment && <Field label={t("perf.self_comment")}><p className="whitespace-pre-wrap text-sm">{a.self_comment}</p></Field>}
          {showManager && a.manager_comment && <Field label={t("perf.manager_comment")}><p className="whitespace-pre-wrap text-sm">{a.manager_comment}</p></Field>}
          {(selfEditable || reviewEditable) && (<>
            <Field label={selfEditable ? t("perf.self_comment") : t("perf.manager_comment")}><textarea name="comment" rows={4} maxLength={4000} /></Field>
            <Button>{selfEditable ? t("perf.submit_self") : t("perf.submit_review")}</Button>
          </>)}
        </form>
      </Card>
    </div>
  );
}
