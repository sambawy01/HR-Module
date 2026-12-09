import Link from "next/link";
import { redirect } from "next/navigation";
import { audit, requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { q, tx } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Bar, Button, Card, Empty, Field, Flash, Grid, PageHead, Tabs, type Tone } from "@/components/ui";
import { str } from "@/lib/format";
import { isDay } from "@/lib/time";

const ENROL_TONE: Record<string, Tone> = { requested: "warn", registered: "info", in_progress: "info", completed: "good", withdrawn: "plain", rejected: "bad" };

async function enrol(fd: FormData) {
  "use server";
  const u = await requireUser();
  const id = Number(fd.get("id"));
  if (!u.employeeId) redirect("/learning?err=1");
  const ok = await tx(async (c) => {
    const r = await c.query<{ needs_approval: boolean; capacity: number | null; taken: string }>(
      `SELECT needs_approval, capacity, (SELECT count(*) FROM enrollments e WHERE e.course_id = c.id AND e.status IN ('registered','in_progress','completed'))::text AS taken
         FROM courses c WHERE id = $1 AND published FOR UPDATE`, [id]);
    const course = r.rows[0];
    if (!course || (course.capacity !== null && Number(course.taken) >= course.capacity)) return false;
    await c.query(`INSERT INTO enrollments (course_id, employee_id, status) VALUES ($1,$2,$3)
                   ON CONFLICT (course_id, employee_id) DO UPDATE SET status = EXCLUDED.status, registered_at = now()
                   WHERE enrollments.status IN ('withdrawn','rejected')`, [id, u.employeeId, course.needs_approval ? "requested" : "registered"]);
    return true;
  });
  redirect(ok ? "/learning?view=mine&msg=1" : "/learning?err=full");
}

async function createCourse(fd: FormData) {
  "use server";
  const u = await requireUser("learning.manage");
  const code = str(fd, "code").toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(code) || str(fd, "title").length < 3) redirect("/learning?view=manage&err=1");
  const cap = Number(fd.get("capacity")) || null;
  const s = str(fd, "starts"), e = str(fd, "ends");
  try {
    await q(`INSERT INTO courses (code, title, title_ar, description, category, provider, duration_minutes, mandatory, needs_approval, capacity, starts_on, ends_on, published)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true)`,
      [code, str(fd, "title"), str(fd, "title_ar"), str(fd, "description"), str(fd, "category") || "general", str(fd, "provider"),
        Math.max(1, Number(fd.get("minutes")) || 60), fd.get("mandatory") === "on", fd.get("approval") === "on", cap, isDay(s) ? s : null, isDay(e) ? e : null]);
  } catch { redirect("/learning?view=manage&err=1"); }
  await audit(u.id, "course.create", "course", code);
  redirect("/learning?view=manage&msg=1");
}

async function decide(fd: FormData) {
  "use server";
  const u = await requireUser("learning.manage");
  const course = Number(fd.get("course")), emp = Number(fd.get("employee"));
  const to = fd.get("ok") === "1" ? "registered" : "rejected";
  await q("UPDATE enrollments SET status = $3 WHERE course_id = $1 AND employee_id = $2 AND status = 'requested'", [course, emp, to]);
  await audit(u.id, `enrol.${to}`, "course", course, { employee: emp });
  redirect("/learning?view=manage&msg=1");
}

/** Mandatory course: enrol everyone active who is not already in. */
async function assignAll(fd: FormData) {
  "use server";
  const u = await requireUser("learning.manage");
  const id = Number(fd.get("id"));
  await q(`INSERT INTO enrollments (course_id, employee_id, status) SELECT $1, id, 'registered' FROM employees WHERE status = 'active' ON CONFLICT DO NOTHING`, [id]);
  await audit(u.id, "course.assign_all", "course", id);
  redirect("/learning?view=manage&msg=1");
}

type Course = { id: string; code: string; title: string; title_ar: string; description: string; category: string; provider: string; duration_minutes: number; mandatory: boolean; needs_approval: boolean; capacity: number | null; taken: string; lessons: string; my: string | null; done: number };

export default async function LearningPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const manage = can(u.role, "learning.manage");
  const view = sp.view === "manage" && manage ? "manage" : sp.view === "mine" ? "mine" : "catalogue";
  const tabs = [
    { key: "catalogue", href: "/learning", label: t("learn.tab_catalogue") },
    { key: "mine", href: "/learning?view=mine", label: t("learn.tab_mine") },
    ...(manage ? [{ key: "manage", href: "/learning?view=manage", label: t("learn.tab_manage") }] : []),
  ];
  const flash = <Flash msg={sp.msg ? t("common.saved") : undefined} err={sp.err === "full" ? t("learn.full") : sp.err ? t("common.error") : undefined} />;
  const courses = await q<Course>(
    `SELECT c.*, (SELECT count(*) FROM enrollments e WHERE e.course_id = c.id AND e.status IN ('registered','in_progress','completed'))::text AS taken,
            (SELECT count(*) FROM course_lessons l WHERE l.course_id = c.id)::text AS lessons,
            m.status AS my, coalesce(cardinality(m.lessons_done), 0) AS done
       FROM courses c LEFT JOIN enrollments m ON m.course_id = c.id AND m.employee_id = $1
      WHERE c.published OR $2 ORDER BY c.mandatory DESC, c.title`, [u.employeeId, manage]);

  if (view !== "manage") {
    const list = view === "mine" ? courses.filter((c) => c.my && c.my !== "withdrawn") : courses;
    const cats = [...new Set(list.map((c) => c.category))].sort();
    return (
      <div>
        <PageHead title={t("nav.learning")} sub={t("learn.sub")} />
        <Tabs items={tabs} active={view} />
        {flash}
        {list.length === 0 ? <Empty>{view === "mine" ? t("learn.none_mine") : t("common.empty")}</Empty> : cats.map((cat) => (
          <section key={cat} className="mb-6">
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-ink-2">{cat}</h2>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{list.filter((c) => c.category === cat).map((c) => {
              const pct = Number(c.lessons) ? Math.round((c.done / Number(c.lessons)) * 100) : 0;
              const full = c.capacity !== null && Number(c.taken) >= c.capacity;
              return (
                <Card key={c.id} title={pick(locale, c.title, c.title_ar)}>
                  <div className="mb-2 flex flex-wrap gap-1 text-xs">
                    <Badge>{c.code}</Badge>{c.mandatory && <Badge tone="warn">{t("learn.mandatory")}</Badge>}
                    {c.my && <Badge tone={ENROL_TONE[c.my]}>{t(`learn.status.${c.my}` as Key)}</Badge>}
                  </div>
                  <p className="mb-3 line-clamp-3 text-sm text-ink-2">{c.description}</p>
                  <p className="text-xs text-ink-2">{c.provider && `${c.provider} · `}{c.duration_minutes} {t("common.minutes")} · {c.lessons} {t("learn.lessons")}{c.capacity ? ` · ${c.taken}/${c.capacity}` : ""}</p>
                  {c.my && ["registered", "in_progress", "completed"].includes(c.my) && <div className="mt-2"><Bar value={pct} /></div>}
                  <div className="mt-3 flex gap-2">
                    {c.my && ["registered", "in_progress", "completed"].includes(c.my) ? <Link href={`/learning/${c.id}`} className="text-accent text-sm">{c.my === "completed" ? t("common.view") : t("learn.continue")} <span className="inline-block rtl:rotate-180">→</span></Link>
                      : c.my === "requested" ? <span className="text-xs text-ink-2">{t("learn.waiting")}</span>
                        : u.employeeId && !full ? <form action={enrol}><input type="hidden" name="id" value={c.id} /><Button>{c.needs_approval ? t("learn.request") : t("learn.enrol")}</Button></form>
                          : full ? <span className="text-xs text-bad">{t("learn.full")}</span> : null}
                    <Link href={`/learning/${c.id}`} className="text-sm text-ink-2">{t("learn.details")}</Link>
                  </div>
                </Card>);
            })}</div>
          </section>))}
      </div>
    );
  }

  const requests = await q<{ course_id: string; employee_id: string; name: string; name_ar: string; title: string; title_ar: string; registered_at: Date }>(
    `SELECT e.course_id, e.employee_id, p.name, p.name_ar, c.title, c.title_ar, e.registered_at FROM enrollments e
       JOIN employees p ON p.id = e.employee_id JOIN courses c ON c.id = e.course_id WHERE e.status = 'requested' ORDER BY e.registered_at`);
  const progress = await q<{ id: string; status: string; n: string }>("SELECT course_id::text AS id, status, count(*)::text AS n FROM enrollments GROUP BY 1, 2");
  const count = (id: string, s: string) => Number(progress.find((p) => p.id === id && p.status === s)?.n ?? 0);
  return (
    <div>
      <PageHead title={t("nav.learning")} />
      <Tabs items={tabs} active="manage" />
      {flash}
      <Card title={t("learn.requests")}>
        {requests.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
          <table><tbody>{requests.map((r) => (
            <tr key={`${r.course_id}-${r.employee_id}`}><td>{pick(locale, r.name, r.name_ar)}</td><td>{pick(locale, r.title, r.title_ar)}</td>
              <td><form action={decide} className="flex gap-2"><input type="hidden" name="course" value={r.course_id} /><input type="hidden" name="employee" value={r.employee_id} />
                <Button name="ok" value="1">{t("common.approve")}</Button><Button kind="secondary" name="ok" value="0">{t("common.reject")}</Button></form></td></tr>))}</tbody></table>)}
      </Card>
      <Card title={t("learn.completion")}>
        <table><thead><tr><th>{t("common.title")}</th><th>{t("learn.status.registered")}</th><th>{t("learn.status.in_progress")}</th><th>{t("learn.status.completed")}</th><th /></tr></thead>
          <tbody>{courses.map((c) => (
            <tr key={c.id}><td><Link className="text-accent" href={`/learning/${c.id}`}>{pick(locale, c.title, c.title_ar)}</Link> {c.mandatory && <Badge tone="warn">{t("learn.mandatory")}</Badge>}</td>
              <td className="num">{count(c.id, "registered")}</td><td className="num">{count(c.id, "in_progress")}</td><td className="num">{count(c.id, "completed")}</td>
              <td>{c.mandatory && <form action={assignAll}><input type="hidden" name="id" value={c.id} /><Button kind="secondary">{t("learn.assign_all")}</Button></form>}</td></tr>))}</tbody></table>
      </Card>
      <Card title={t("learn.new")}>
        <form action={createCourse} className="space-y-3">
          <Grid cols={4}>
            <Field label={t("common.code")}><input name="code" required pattern="[A-Za-z0-9][A-Za-z0-9-]{1,19}" /></Field>
            <Field label={t("common.title")}><input name="title" required minLength={3} /></Field>
            <Field label={t("common.title_ar")}><input name="title_ar" dir="rtl" /></Field>
            <Field label={t("learn.category")}><input name="category" defaultValue="general" /></Field>
            <Field label={t("learn.provider")}><input name="provider" /></Field>
            <Field label={t("common.minutes")}><input name="minutes" type="number" min={1} defaultValue={60} /></Field>
            <Field label={t("learn.capacity")}><input name="capacity" type="number" min={1} /></Field>
            <Field label={t("common.from")}><input name="starts" type="date" /></Field>
          </Grid>
          <Field label={t("common.description")}><textarea name="description" rows={3} /></Field>
          <div className="flex gap-6 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" name="mandatory" /> {t("learn.mandatory")}</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="approval" /> {t("learn.needs_approval")}</label>
          </div>
          <p className="text-xs text-ink-2">{t("learn.lessons_hint")}</p>
          <Button>{t("common.add")}</Button>
        </form>
      </Card>
    </div>
  );
}
