import Link from "next/link";
import { redirect } from "next/navigation";
import { audit, requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { q, ymd } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, Empty, Field, Flash, Grid, LinkButton, PageHead, Tabs } from "@/components/ui";
import { str } from "@/lib/format";
import { isDay } from "@/lib/time";
import { today } from "@/lib/hr/store";
import type { Question } from "@/lib/hr/performance";

/** Ready-made question sets. HR can add their own lines on top (each becomes a 1–5 question). */
const TEMPLATES: Record<string, Question[]> = {
  engagement: [
    { id: "q1", type: "scale", text: "I am proud to work for this company", text_ar: "أنا فخور بالعمل في هذه الشركة" },
    { id: "q2", type: "scale", text: "I know what is expected of me at work", text_ar: "أعرف ما هو متوقع مني في العمل" },
    { id: "q3", type: "scale", text: "I have the tools and resources to do my job well", text_ar: "لدي الأدوات والموارد اللازمة لأداء عملي جيداً" },
    { id: "q4", type: "scale", text: "My manager cares about me as a person", text_ar: "مديري يهتم بي كشخص" },
    { id: "q5", type: "scale", text: "I receive recognition for good work", text_ar: "أحصل على التقدير عند أداء عمل جيد" },
    { id: "q6", type: "scale", text: "I see a future for myself here", text_ar: "أرى مستقبلاً لي هنا" },
    { id: "q7", type: "enps", text: "How likely are you to recommend this company as a place to work? (0–10)", text_ar: "ما مدى احتمال أن توصي بهذه الشركة كمكان للعمل؟ (٠–١٠)" },
    { id: "q8", type: "text", text: "What one thing would make this a better place to work?", text_ar: "ما الشيء الواحد الذي يجعل هذا المكان أفضل للعمل؟" },
  ],
  satisfaction: [
    { id: "q1", type: "scale", text: "I am satisfied with my pay and benefits", text_ar: "أنا راضٍ عن راتبي ومزاياي" },
    { id: "q2", type: "scale", text: "I am satisfied with my working hours and shifts", text_ar: "أنا راضٍ عن ساعات العمل والورديات" },
    { id: "q3", type: "scale", text: "I am satisfied with training and development", text_ar: "أنا راضٍ عن التدريب والتطوير" },
    { id: "q4", type: "scale", text: "I am satisfied with my workplace and safety", text_ar: "أنا راضٍ عن بيئة العمل والسلامة" },
    { id: "q5", type: "choice", text: "Which matters most to you?", text_ar: "ما الأهم بالنسبة لك؟", options: ["Pay", "Growth", "Balance", "Team"] },
    { id: "q6", type: "text", text: "Any other comments", text_ar: "أي ملاحظات أخرى" },
  ],
  pulse: [
    { id: "q1", type: "scale", text: "How was your work week?", text_ar: "كيف كان أسبوع عملك؟" },
    { id: "q2", type: "scale", text: "I feel supported by my team", text_ar: "أشعر بدعم فريقي" },
    { id: "q3", type: "text", text: "Anything we should know?", text_ar: "هل هناك ما يجب أن نعرفه؟" },
  ],
};

async function createSurvey(fd: FormData) {
  "use server";
  const u = await requireUser("surveys.manage");
  const tpl = str(fd, "template");
  const opens = str(fd, "opens"), closes = str(fd, "closes");
  if (!isDay(opens) || !isDay(closes) || closes < opens || str(fd, "title").length < 3) redirect("/surveys?view=manage&err=1");
  const questions: Question[] = [...(TEMPLATES[tpl] ?? [])];
  str(fd, "extra").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 30)
    .forEach((text, i) => questions.push({ id: `x${i + 1}`, type: "scale", text: text.slice(0, 300) }));
  if (!questions.length) redirect("/surveys?view=manage&err=1");
  const kind = ["engagement", "satisfaction", "pulse", "exit", "other"].includes(str(fd, "kind")) ? str(fd, "kind") : "other";
  await q(`INSERT INTO surveys (title, title_ar, description, kind, anonymous, questions, opens_on, closes_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [str(fd, "title"), str(fd, "title_ar"), str(fd, "description"), kind, fd.get("anonymous") === "on", JSON.stringify(questions), opens, closes, u.id]);
  redirect("/surveys?view=manage&msg=1");
}

async function setStatus(fd: FormData) {
  "use server";
  const u = await requireUser("surveys.manage");
  const id = Number(fd.get("id")), to = str(fd, "to");
  if (!["open", "closed"].includes(to)) redirect("/surveys?view=manage&err=1");
  await q("UPDATE surveys SET status = $2 WHERE id = $1", [id, to]);
  await audit(u.id, `survey.${to}`, "survey", id);
  redirect("/surveys?view=manage&msg=1");
}

export default async function SurveysPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const manage = can(u.role, "surveys.manage");
  const view = sp.view === "manage" && manage ? "manage" : "mine";
  const tabs = [{ key: "mine", href: "/surveys", label: t("survey.tab_mine") }, ...(manage ? [{ key: "manage", href: "/surveys?view=manage", label: t("survey.tab_manage") }] : [])];
  const flash = <Flash msg={sp.msg ? t("common.saved") : undefined} err={sp.err ? t("common.error") : undefined} />;

  if (view === "mine") {
    const list = await q<{ id: string; title: string; title_ar: string; description: string; kind: string; anonymous: boolean; closes_on: Date; done: boolean }>(
      `SELECT s.id, s.title, s.title_ar, s.description, s.kind, s.anonymous, s.closes_on,
              EXISTS (SELECT 1 FROM survey_participation p WHERE p.survey_id = s.id AND p.employee_id = $1) AS done
         FROM surveys s WHERE s.status = 'open' AND $2::date BETWEEN s.opens_on AND s.closes_on ORDER BY s.closes_on`, [u.employeeId, today()]);
    return (
      <div>
        <PageHead title={t("nav.surveys")} sub={t("survey.sub")} />
        <Tabs items={tabs} active="mine" />
        {flash}
        {!u.employeeId ? <Empty>{t("common.no_employee")}</Empty> : list.length === 0 ? <Empty>{t("survey.none_open")}</Empty> : (
          <div className="grid gap-4 md:grid-cols-2">{list.map((s) => (
            <Card key={s.id} title={pick(locale, s.title, s.title_ar)}>
              <p className="text-sm text-ink-2 mb-3">{s.description}</p>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge tone="info">{t(`survey.kind.${s.kind}` as Key)}</Badge>
                {s.anonymous && <Badge tone="good">{t("survey.anonymous")}</Badge>}
                <span className="text-ink-2">{t("survey.closes")} {ymd(s.closes_on)}</span>
              </div>
              <div className="mt-4">{s.done ? <Badge tone="good">✓ {t("survey.thanks")}</Badge> : <LinkButton kind="primary" href={`/surveys/${s.id}`}>{t("survey.take")}</LinkButton>}</div>
            </Card>))}</div>)}
      </div>
    );
  }

  const all = await q<{ id: string; title: string; title_ar: string; kind: string; status: string; anonymous: boolean; opens_on: Date; closes_on: Date; n: string; staff: string }>(
    `SELECT s.*, (SELECT count(*) FROM survey_participation p WHERE p.survey_id = s.id)::text AS n,
            (SELECT count(*) FROM employees WHERE status = 'active')::text AS staff FROM surveys s ORDER BY s.created_at DESC`);
  return (
    <div>
      <PageHead title={t("nav.surveys")} />
      <Tabs items={tabs} active="manage" />
      {flash}
      <Card>
        {all.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
          <table><thead><tr><th>{t("common.title")}</th><th>{t("common.type")}</th><th>{t("common.from")} – {t("common.to")}</th><th>{t("survey.response_rate")}</th><th>{t("common.status")}</th><th /></tr></thead>
            <tbody>{all.map((s) => (
              <tr key={s.id}><td>{pick(locale, s.title, s.title_ar)} {s.anonymous && <Badge>{t("survey.anonymous")}</Badge>}</td><td>{t(`survey.kind.${s.kind}` as Key)}</td>
                <td className="num text-xs">{ymd(s.opens_on)} – {ymd(s.closes_on)}</td>
                <td className="num">{s.n} / {s.staff} ({Number(s.staff) ? Math.round((Number(s.n) / Number(s.staff)) * 100) : 0}%)</td>
                <td><Badge tone={s.status === "open" ? "info" : s.status === "closed" ? "plain" : "warn"}>{t(`common.${s.status}` as Key)}</Badge></td>
                <td className="flex gap-2">
                  <Link className="text-accent text-sm" href={`/surveys/${s.id}?view=results`}>{t("survey.results")}</Link>
                  {s.status !== "closed" && <form action={setStatus}><input type="hidden" name="id" value={s.id} /><input type="hidden" name="to" value={s.status === "draft" ? "open" : "closed"} /><Button kind="secondary">{s.status === "draft" ? t("survey.launch") : t("common.close")}</Button></form>}
                </td></tr>))}</tbody></table>)}
      </Card>
      <Card title={t("survey.new")}>
        <form action={createSurvey} className="space-y-3">
          <Grid cols={3}>
            <Field label={t("common.title")}><input name="title" required minLength={3} /></Field>
            <Field label={t("common.title_ar")}><input name="title_ar" dir="rtl" /></Field>
            <Field label={t("common.type")}><select name="kind">{["engagement", "satisfaction", "pulse", "exit", "other"].map((k) => <option key={k} value={k}>{t(`survey.kind.${k}` as Key)}</option>)}</select></Field>
            <Field label={t("survey.template")}><select name="template"><option value="engagement">{t("survey.kind.engagement")}</option><option value="satisfaction">{t("survey.kind.satisfaction")}</option><option value="pulse">{t("survey.kind.pulse")}</option><option value="">{t("survey.blank")}</option></select></Field>
            <Field label={t("common.from")}><input type="date" name="opens" required /></Field>
            <Field label={t("common.to")}><input type="date" name="closes" required /></Field>
          </Grid>
          <Field label={t("common.description")}><input name="description" /></Field>
          <Field label={t("survey.extra")} hint={t("survey.extra_hint")}><textarea name="extra" rows={3} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="anonymous" defaultChecked /> {t("survey.anonymous_hint")}</label>
          <Button>{t("common.add")}</Button>
        </form>
      </Card>
    </div>
  );
}
