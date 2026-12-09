import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one, q, tx } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Bar, Button, Card, Empty, Field, Flash, PageHead, Stat, Stats } from "@/components/ui";
import { surveyResults, validAnswers, type Question } from "@/lib/hr/performance";
import { today } from "@/lib/hr/store";

type Survey = { id: string; title: string; title_ar: string; description: string; anonymous: boolean; questions: Question[]; status: string; opens_on: Date; closes_on: Date };

async function answer(fd: FormData) {
  "use server";
  const u = await requireUser();
  const id = Number(fd.get("id"));
  const s = await one<Survey>("SELECT * FROM surveys WHERE id = $1 AND status = 'open' AND $2::date BETWEEN opens_on AND closes_on", [id, today()]);
  if (!s || !u.employeeId) redirect("/surveys?err=1");
  const answers: Record<string, unknown> = {};
  for (const qn of s.questions) {
    const raw = String(fd.get(qn.id) ?? "").trim();
    if (!raw) continue;
    answers[qn.id] = qn.type === "scale" || qn.type === "enps" ? Number(raw) : raw.slice(0, 2000);
  }
  if (!validAnswers(s.questions, answers)) redirect(`/surveys/${id}?err=1`);
  const ok = await tx(async (c) => {
    // The participation row stops a second answer; it is kept apart from the answers so anonymity holds.
    const p = await c.query("INSERT INTO survey_participation (survey_id, employee_id, submitted_on) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [id, u.employeeId, today()]);
    if (!p.rowCount) return false;
    const dept = await c.query<{ department_id: string | null }>("SELECT department_id FROM employees WHERE id = $1", [u.employeeId]);
    await c.query("INSERT INTO survey_responses (survey_id, employee_id, department_id, answers) VALUES ($1,$2,$3,$4)",
      [id, s.anonymous ? null : u.employeeId, dept.rows[0]?.department_id ?? null, JSON.stringify(answers)]);
    return true;
  });
  redirect(ok ? "/surveys?msg=1" : "/surveys?err=1");
}

export default async function SurveyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const id = Number((await params).id);
  const sp = await searchParams;
  const s = Number.isSafeInteger(id) ? await one<Survey>("SELECT * FROM surveys WHERE id = $1", [id]) : null;
  if (!s) notFound();
  const qt = (qn: Question) => pick(locale, qn.text, qn.text_ar);

  if (sp.view === "results") {
    if (!can(u.role, "surveys.manage")) redirect("/surveys");
    const depts = await q<{ id: string; name: string; name_ar: string }>("SELECT id, name, name_ar FROM departments ORDER BY name");
    const dept = sp.dept ? Number(sp.dept) : null;
    const rows = await q<{ answers: Record<string, unknown> }>("SELECT answers FROM survey_responses WHERE survey_id = $1 AND ($2::bigint IS NULL OR department_id = $2)", [id, dept]);
    const res = surveyResults(s.questions, rows.map((r) => r.answers));
    const enps = res?.find((r) => r.type === "enps")?.enps;
    const scales = res?.filter((r) => r.type === "scale" && r.average !== undefined) ?? [];
    const avg = scales.length ? Math.round((scales.reduce((a, r) => a + r.average!, 0) / scales.length) * 100) / 100 : null;
    return (
      <div>
        <PageHead title={pick(locale, s.title, s.title_ar)} sub={t("survey.results")} actions={<Link href="/surveys?view=manage" className="text-accent text-sm"><span className="inline-block rtl:rotate-180">←</span> {t("nav.surveys")}</Link>} />
        <form className="mb-4 flex items-end gap-2">
          <input type="hidden" name="view" value="results" />
          <Field label={t("common.department")}><select name="dept" defaultValue={sp.dept ?? ""}><option value="">{t("common.all")}</option>{depts.map((d) => <option key={d.id} value={d.id}>{pick(locale, d.name, d.name_ar)}</option>)}</select></Field>
          <Button kind="secondary">{t("common.filter")}</Button>
        </form>
        {!res ? <Empty>{t("survey.too_few")}</Empty> : (<>
          <Stats>
            <Stat label={t("survey.responses")} value={rows.length} />
            <Stat label={t("survey.avg_score")} value={avg ?? "–"} hint="/ 5" />
            {enps !== undefined && <Stat label="eNPS" value={enps} hint={t("survey.enps_hint")} tone={enps >= 20 ? "good" : enps < 0 ? "bad" : undefined} />}
          </Stats>
          {s.questions.map((qn) => {
            const r = res.find((x) => x.id === qn.id)!;
            return (
              <Card key={qn.id} title={qt(qn)}>
                <p className="text-xs text-ink-2 mb-2">{t("survey.responses")}: {r.responses}</p>
                {r.type === "scale" && r.average !== undefined && <div className="flex items-center gap-3"><div className="w-64"><Bar value={r.average} max={5} /></div><span className="num">{r.average} / 5</span></div>}
                {r.type === "enps" && <p className="num text-lg">eNPS {r.enps}</p>}
                {r.type === "choice" && r.counts && <table><tbody>{Object.entries(r.counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => <tr key={k}><td>{k}</td><td className="w-64"><Bar value={v} max={r.responses} /></td><td className="num">{v}</td></tr>)}</tbody></table>}
                {r.type === "text" && <ul className="space-y-1 text-sm">{(r.texts ?? []).map((x, i) => <li key={i} className="border-b border-wash py-1">“{x}”</li>)}</ul>}
              </Card>);
          })}
        </>)}
      </div>
    );
  }

  const done = u.employeeId ? await one("SELECT 1 FROM survey_participation WHERE survey_id = $1 AND employee_id = $2", [id, u.employeeId]) : null;
  const open = s.status === "open";
  return (
    <div>
      <PageHead title={pick(locale, s.title, s.title_ar)} sub={s.description} />
      <Flash err={sp.err ? t("common.error") : undefined} />
      {s.anonymous && <p className="mb-4 rounded-md bg-good-wash p-3 text-sm">{t("survey.anonymous_note")}</p>}
      {done ? <Empty>✓ {t("survey.thanks")}</Empty> : !open || !u.employeeId ? <Empty>{t("survey.not_open")}</Empty> : (
        <form action={answer} className="space-y-4">
          <input type="hidden" name="id" value={s.id} />
          {s.questions.map((qn, i) => (
            <Card key={qn.id}>
              <fieldset>
                <legend className="mb-3 font-medium">{i + 1}. {qt(qn)}</legend>
                {qn.type === "scale" && <div className="flex flex-wrap gap-4">{[1, 2, 3, 4, 5].map((v) => (
                  <label key={v} className="flex items-center gap-1 text-sm"><input type="radio" name={qn.id} value={v} />{v} <span className="text-xs text-ink-2">{v === 1 ? t("survey.disagree") : v === 5 ? t("survey.agree") : ""}</span></label>))}</div>}
                {qn.type === "enps" && <div className="flex flex-wrap gap-3">{Array.from({ length: 11 }, (_, v) => (
                  <label key={v} className="flex flex-col items-center text-sm"><input type="radio" name={qn.id} value={v} />{v}</label>))}</div>}
                {qn.type === "choice" && <div className="flex flex-wrap gap-4">{(qn.options ?? []).map((o) => (
                  <label key={o} className="flex items-center gap-1 text-sm"><input type="radio" name={qn.id} value={o} />{o}</label>))}</div>}
                {qn.type === "text" && <textarea name={qn.id} rows={3} maxLength={2000} className="w-full" />}
              </fieldset>
            </Card>))}
          <p className="text-xs text-ink-2">{t("survey.optional")}</p>
          <Button>{t("common.submit")}</Button>
        </form>)}
    </div>
  );
}
