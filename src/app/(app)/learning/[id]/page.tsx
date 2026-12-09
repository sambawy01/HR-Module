import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { audit, requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one, q, tx } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Bar, Button, Card, Empty, Field, Flash, Grid, PageHead } from "@/components/ui";
import { str } from "@/lib/format";
import { storeFile } from "@/lib/hr/store";

type Lesson = { id: string; seq: number; title: string; kind: "video" | "link" | "text" | "file"; url: string | null; body: string; file_id: string | null; minutes: number };

async function markDone(fd: FormData) {
  "use server";
  const u = await requireUser();
  const course = Number(fd.get("course")), lesson = Number(fd.get("lesson"));
  if (!u.employeeId) redirect(`/learning/${course}`);
  await tx(async (c) => {
    const r = await c.query<{ lessons_done: string[] }>(
      `UPDATE enrollments SET lessons_done = CASE WHEN $3 = ANY(lessons_done) THEN lessons_done ELSE lessons_done || $3::bigint END,
              status = CASE WHEN status = 'registered' THEN 'in_progress' ELSE status END
        WHERE course_id = $1 AND employee_id = $2 AND status IN ('registered','in_progress','completed') RETURNING lessons_done`, [course, u.employeeId, lesson]);
    if (!r.rowCount) return;
    const total = await c.query<{ n: string }>("SELECT count(*)::text AS n FROM course_lessons WHERE course_id = $1", [course]);
    if (r.rows[0].lessons_done.length >= Number(total.rows[0].n))
      await c.query("UPDATE enrollments SET status = 'completed', completed_at = COALESCE(completed_at, now()) WHERE course_id = $1 AND employee_id = $2", [course, u.employeeId]);
  });
  redirect(`/learning/${course}?msg=1#l${lesson}`);
}

async function withdraw(fd: FormData) {
  "use server";
  const u = await requireUser();
  const course = Number(fd.get("course"));
  await q("UPDATE enrollments SET status = 'withdrawn' WHERE course_id = $1 AND employee_id = $2 AND status IN ('requested','registered','in_progress')", [course, u.employeeId]);
  redirect("/learning?view=mine&msg=1");
}

async function addLesson(fd: FormData) {
  "use server";
  const u = await requireUser("learning.manage");
  const course = Number(fd.get("course"));
  const kind = str(fd, "kind");
  const url = str(fd, "url");
  if (!["video", "link", "text", "file"].includes(kind) || str(fd, "title").length < 2) redirect(`/learning/${course}?err=1`);
  if ((kind === "video" || kind === "link") && !/^https:\/\/\S+$/.test(url)) redirect(`/learning/${course}?err=url`);
  const f = fd.get("file");
  try {
    await tx(async (c) => {
      const fileId = kind === "file" && f instanceof File && f.size ? await storeFile(c, f, { visibility: "public", employeeId: null, by: u.id }) : null;
      if (kind === "file" && !fileId) throw new Error("file");
      await c.query(`INSERT INTO course_lessons (course_id, seq, title, kind, url, body, file_id, minutes)
                     VALUES ($1, (SELECT coalesce(max(seq), 0) + 1 FROM course_lessons WHERE course_id = $1), $2, $3, $4, $5, $6, $7)`,
        [course, str(fd, "title"), kind, url || null, str(fd, "body"), fileId, Math.max(1, Number(fd.get("minutes")) || 10)]);
    });
  } catch { redirect(`/learning/${course}?err=1`); }
  await audit(u.id, "lesson.add", "course", course);
  redirect(`/learning/${course}?msg=1`);
}

async function togglePublish(fd: FormData) {
  "use server";
  await requireUser("learning.manage");
  const course = Number(fd.get("course"));
  await q("UPDATE courses SET published = NOT published WHERE id = $1", [course]);
  redirect(`/learning/${course}?msg=1`);
}

/** YouTube and Vimeo links play inside the page; any other https video opens in a new tab. */
function embedUrl(url: string): string | null {
  const yt = url.match(/^https:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{6,20})/);
  if (yt) return `https://www.youtube-nocookie.com/embed/${yt[1]}`;
  const vm = url.match(/^https:\/\/(?:www\.)?vimeo\.com\/(\d+)/);
  if (vm) return `https://player.vimeo.com/video/${vm[1]}`;
  return null;
}

export default async function CoursePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const id = Number((await params).id);
  const sp = await searchParams;
  const manage = can(u.role, "learning.manage");
  const c = Number.isSafeInteger(id) ? await one<{ id: string; code: string; title: string; title_ar: string; description: string; provider: string; duration_minutes: number; mandatory: boolean; published: boolean }>(
    "SELECT * FROM courses WHERE id = $1 AND (published OR $2)", [id, manage]) : null;
  if (!c) notFound();
  const lessons = await q<Lesson>("SELECT * FROM course_lessons WHERE course_id = $1 ORDER BY seq", [id]);
  const me = u.employeeId ? await one<{ status: string; lessons_done: string[] }>("SELECT status, lessons_done FROM enrollments WHERE course_id = $1 AND employee_id = $2", [id, u.employeeId]) : null;
  const active = me && ["registered", "in_progress", "completed"].includes(me.status);
  const done = new Set((me?.lessons_done ?? []).map(String));
  const pct = lessons.length ? Math.round((done.size / lessons.length) * 100) : 0;

  return (
    <div>
      <PageHead title={pick(locale, c.title, c.title_ar)} sub={`${c.code}${c.provider ? ` · ${c.provider}` : ""} · ${c.duration_minutes} ${t("common.minutes")}`}
        actions={<Link href="/learning" className="text-accent text-sm"><span className="inline-block rtl:rotate-180">←</span> {t("nav.learning")}</Link>} />
      <Flash msg={sp.msg ? t("common.saved") : undefined} err={sp.err === "url" ? t("learn.err_url") : sp.err ? t("common.error") : undefined} />
      <Card>
        <p className="whitespace-pre-wrap text-sm">{c.description}</p>
        {me && <div className="mt-4 flex items-center gap-3">
          <Badge tone={me.status === "completed" ? "good" : "info"}>{t(`learn.status.${me.status}` as Key)}</Badge>
          {active && <><div className="w-48"><Bar value={pct} /></div><span className="num text-sm">{done.size} / {lessons.length}</span></>}
          {active && me.status !== "completed" && !c.mandatory && <form action={withdraw}><input type="hidden" name="course" value={c.id} /><Button kind="secondary">{t("learn.withdraw")}</Button></form>}
        </div>}
        {!active && !manage && <p className="mt-3 text-sm text-ink-2">{t("learn.enrol_first")}</p>}
      </Card>

      {lessons.length === 0 ? <Empty>{t("learn.no_lessons")}</Empty> : lessons.map((l) => {
        const show = active || manage;
        const embed = l.kind === "video" && l.url ? embedUrl(l.url) : null;
        return (
          <Card key={l.id} title={`${l.seq}. ${l.title}`} actions={<span className="text-xs text-ink-2">{t(`learn.kind.${l.kind}` as Key)} · {l.minutes} {t("common.minutes")}</span>}>
            <div id={`l${l.id}`} />
            {show ? (<>
              {embed && <div className="mb-3 aspect-video w-full max-w-3xl"><iframe src={embed} title={l.title} className="h-full w-full rounded" allow="encrypted-media; fullscreen" sandbox="allow-scripts allow-same-origin allow-presentation" /></div>}
              {l.url && !embed && <a href={l.url} target="_blank" rel="noopener noreferrer" className="text-accent">{t("learn.open")} ↗</a>}
              {l.file_id && <a href={`/api/files/${l.file_id}`} target="_blank" className="text-accent">{t("learn.open_file")} ↗</a>}
              {l.body && <p className="mt-2 whitespace-pre-wrap text-sm">{l.body}</p>}
              {active && <div className="mt-3">{done.has(l.id) ? <Badge tone="good">✓ {t("learn.done")}</Badge> :
                <form action={markDone}><input type="hidden" name="course" value={c.id} /><input type="hidden" name="lesson" value={l.id} /><Button kind="secondary">{t("learn.mark_done")}</Button></form>}</div>}
            </>) : <p className="text-sm text-ink-2">🔒</p>}
          </Card>);
      })}

      {manage && (
        <Card title={t("learn.add_lesson")} actions={<form action={togglePublish}><input type="hidden" name="course" value={c.id} /><Button kind="secondary">{c.published ? t("learn.unpublish") : t("learn.publish")}</Button></form>}>
          <form action={addLesson} className="space-y-3" encType="multipart/form-data">
            <input type="hidden" name="course" value={c.id} />
            <Grid cols={4}>
              <Field label={t("common.title")}><input name="title" required /></Field>
              <Field label={t("common.type")}><select name="kind">{["video", "link", "text", "file"].map((k) => <option key={k} value={k}>{t(`learn.kind.${k}` as Key)}</option>)}</select></Field>
              <Field label="URL (https://)"><input name="url" type="url" /></Field>
              <Field label={t("common.minutes")}><input name="minutes" type="number" min={1} defaultValue={10} /></Field>
            </Grid>
            <Field label={t("learn.body")}><textarea name="body" rows={3} /></Field>
            <Field label={t("common.file")}><input type="file" name="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx" /></Field>
            <Button>{t("common.add")}</Button>
          </form>
        </Card>)}
    </div>
  );
}
