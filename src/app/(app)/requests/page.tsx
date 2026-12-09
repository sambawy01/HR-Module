import Link from "next/link";
import { redirect } from "next/navigation";
import { audit, requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one, q, tx, ymd } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, Empty, Field, Flash, Grid, PageHead, Tabs, type Tone } from "@/components/ui";
import { money, str } from "@/lib/format";
import { parseAmountToMinor } from "@/lib/payroll/money";
import { storeFile } from "@/lib/hr/store";

const KINDS = ["salary_certificate", "employment_letter", "experience_letter", "salary_advance", "data_update", "equipment", "complaint", "other"] as const;
const LETTERS = new Set(["salary_certificate", "employment_letter", "experience_letter"]);
const TONE: Record<string, Tone> = { open: "warn", in_progress: "info", done: "good", rejected: "bad", cancelled: "plain" };

async function create(fd: FormData) {
  "use server";
  const u = await requireUser();
  if (!u.employeeId) redirect("/requests");
  const kind = str(fd, "kind");
  if (!(KINDS as readonly string[]).includes(kind)) redirect("/requests?err=1");
  const subject = str(fd, "subject") || kind;
  let amount: string | null = null;
  if (kind === "salary_advance") { try { amount = parseAmountToMinor(str(fd, "amount")).toString(); } catch { redirect("/requests?err=1"); } }
  const r = await one<{ id: string }>("INSERT INTO hr_requests (employee_id, kind, subject, details, amount_minor) VALUES ($1,$2,$3,$4,$5) RETURNING id",
    [u.employeeId, kind, subject.slice(0, 200).padEnd(3, "."), str(fd, "details").slice(0, 4000), amount]);
  await audit(u.id, "request.create", "hr_request", r!.id, { kind });
  redirect("/requests?msg=1");
}

async function handle(fd: FormData) {
  "use server";
  const u = await requireUser("requests.handle");
  const id = Number(fd.get("id")), status = str(fd, "status");
  if (!["open", "in_progress", "done", "rejected"].includes(status)) redirect("/requests?view=queue");
  const file = fd.get("file");
  await tx(async (c) => {
    const owner = await c.query<{ employee_id: string }>("SELECT employee_id FROM hr_requests WHERE id = $1", [id]);
    if (!owner.rowCount) return;
    let fileId: number | null = null;
    if (file instanceof File && file.size > 0) fileId = await storeFile(c, file, { visibility: "employee", employeeId: Number(owner.rows[0].employee_id), by: u.id });
    await c.query(
      `UPDATE hr_requests SET status = $2, response = $3, assigned_to = COALESCE(assigned_to, $4), response_file_id = COALESCE($5, response_file_id),
              closed_at = CASE WHEN $2 IN ('done','rejected') THEN now() ELSE NULL END WHERE id = $1`,
      [id, status, str(fd, "response").slice(0, 2000), u.id, fileId]);
  });
  await audit(u.id, "request.update", "hr_request", id, { status });
  redirect("/requests?view=queue&msg=1");
}

async function cancelReq(fd: FormData) {
  "use server";
  const u = await requireUser();
  await q("UPDATE hr_requests SET status = 'cancelled', closed_at = now() WHERE id = $1 AND employee_id = $2 AND status = 'open'", [Number(fd.get("id")), u.employeeId]);
  redirect("/requests?msg=1");
}

export default async function RequestsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const handler = can(u.role, "requests.handle");
  const view = sp.view ?? (u.employeeId ? "mine" : "queue");
  const tabs = [
    ...(u.employeeId ? [{ key: "mine", href: "/requests?view=mine", label: t("req.tab_mine") }] : []),
    ...(handler ? [{ key: "queue", href: "/requests?view=queue", label: t("req.tab_queue") }] : []),
  ];
  const flash = <Flash msg={sp.msg ? t("common.saved") : undefined} err={sp.err ? t("req.err") : undefined} />;

  if (view === "queue" && handler) {
    const status = sp.status ?? "active";
    const rows = await q<{ id: string; employee_id: string; name: string; name_ar: string; kind: string; subject: string; details: string; amount_minor: string | null; status: string; response: string; created_at: Date; response_file_id: string | null }>(
      `SELECT r.*, e.name, e.name_ar FROM hr_requests r JOIN employees e ON e.id = r.employee_id
        WHERE ($1 = 'all' OR ($1 = 'active' AND r.status IN ('open','in_progress')) OR r.status = $1) ORDER BY r.created_at DESC LIMIT 200`, [status]);
    return (
      <div>
        <PageHead title={t("nav.requests")} sub={t("req.queue_sub")} actions={
          <form className="flex gap-2"><input type="hidden" name="view" value="queue" />
            <select name="status" defaultValue={status} className="w-40">{["active", "done", "rejected", "all"].map((s) => <option key={s} value={s}>{t(`req.filter.${s}` as Key)}</option>)}</select>
            <Button kind="secondary">{t("common.filter")}</Button></form>} />
        <Tabs items={tabs} active="queue" />
        {flash}
        {rows.length === 0 ? <Card><Empty>{t("common.empty")}</Empty></Card> : rows.map((r) => (
          <Card key={r.id} title={`#${r.id} · ${t(`req.kind.${r.kind}` as Key)} — ${pick(locale, r.name, r.name_ar)}`}
            actions={<Badge tone={TONE[r.status]}>{t(`req.${r.status}` as Key)}</Badge>}>
            <div className="mb-3 text-sm"><div className="font-medium">{r.subject}</div>{r.details && <p className="whitespace-pre-wrap text-ink-2">{r.details}</p>}
              {r.amount_minor && <div className="num">{t("common.amount")}: {money(r.amount_minor)}</div>}
              <div className="num text-xs text-ink-2">{ymd(r.created_at)}</div></div>
            <form action={handle} className="space-y-2">
              <input type="hidden" name="id" value={r.id} />
              <Grid cols={3}>
                <Field label={t("common.status")}><select name="status" defaultValue={r.status === "open" ? "in_progress" : r.status}>{["open", "in_progress", "done", "rejected"].map((s) => <option key={s} value={s}>{t(`req.${s}` as Key)}</option>)}</select></Field>
                <Field label={t("req.response")} className="md:col-span-2"><input name="response" defaultValue={r.response} /></Field>
              </Grid>
              <div className="flex flex-wrap items-end gap-2">
                <Field label={t("req.attach")}><input type="file" name="file" accept="application/pdf,image/*" /></Field>
                <Button>{t("common.save")}</Button>
                {LETTERS.has(r.kind) && <Link target="_blank" className="rounded-md border border-rule px-3 py-1.5 text-sm" href={`/requests/${r.id}/letter`}>{t("req.generate_letter")}</Link>}
              </div>
            </form>
          </Card>))}
      </div>
    );
  }

  if (!u.employeeId) redirect("/");
  const mine = await q<{ id: string; kind: string; subject: string; status: string; response: string; created_at: Date; response_file_id: string | null; amount_minor: string | null }>(
    "SELECT * FROM hr_requests WHERE employee_id = $1 ORDER BY created_at DESC", [u.employeeId]);
  return (
    <div>
      <PageHead title={t("nav.requests")} />
      <Tabs items={tabs} active="mine" />
      {flash}
      <Card title={t("req.new")}>
        <form action={create} className="space-y-3">
          <Grid cols={3}>
            <Field label={t("common.type")}><select name="kind">{KINDS.map((k) => <option key={k} value={k}>{t(`req.kind.${k}` as Key)}</option>)}</select></Field>
            <Field label={t("req.subject")}><input name="subject" maxLength={200} /></Field>
            <Field label={t("req.amount_if_advance")}><input name="amount" inputMode="decimal" /></Field>
          </Grid>
          <Field label={t("req.details")}><textarea name="details" rows={3} maxLength={4000} /></Field>
          <Button>{t("common.submit")}</Button>
        </form>
      </Card>
      <Card title={t("req.my")}>
        {mine.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
          <table><thead><tr><th>#</th><th>{t("common.type")}</th><th>{t("req.subject")}</th><th>{t("common.status")}</th><th>{t("req.response")}</th><th /></tr></thead>
            <tbody>{mine.map((r) => (
              <tr key={r.id}><td className="num">{r.id}</td><td>{t(`req.kind.${r.kind}` as Key)}</td><td>{r.subject}<div className="num text-xs text-ink-2">{ymd(r.created_at)}</div></td>
                <td><Badge tone={TONE[r.status]}>{t(`req.${r.status}` as Key)}</Badge></td>
                <td className="text-sm">{r.response}{r.response_file_id && <div><a className="text-accent" href={`/api/files/${r.response_file_id}?download=1`}>{t("common.download")}</a></div>}</td>
                <td>{r.status === "open" && <form action={cancelReq}><input type="hidden" name="id" value={r.id} /><Button kind="secondary">{t("common.cancel")}</Button></form>}</td></tr>))}</tbody></table>)}
      </Card>
    </div>
  );
}
