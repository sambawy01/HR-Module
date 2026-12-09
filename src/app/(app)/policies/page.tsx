import Link from "next/link";
import { redirect } from "next/navigation";
import { audit, requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one, q, tx, ymd } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, Empty, Field, Flash, Grid, PageHead, Tabs } from "@/components/ui";
import { str } from "@/lib/format";
import { isDay } from "@/lib/time";
import { storeFile } from "@/lib/hr/store";

const CATEGORIES = ["policy", "procedure", "regulation", "handbook", "form"] as const;

async function acknowledge(fd: FormData) {
  "use server";
  const u = await requireUser();
  const id = Number(fd.get("id"));
  if (!u.employeeId) redirect("/policies?err=1");
  await q(`INSERT INTO policy_acks (policy_id, version, employee_id) SELECT id, version, $2 FROM policies WHERE id = $1 AND published ON CONFLICT DO NOTHING`, [id, u.employeeId]);
  redirect(`/policies?open=${id}&msg=1`);
}

/** Saving with "new version" ticked raises the version, so everyone has to acknowledge again. */
async function savePolicy(fd: FormData) {
  "use server";
  const u = await requireUser("policies.manage");
  const id = fd.get("id") ? Number(fd.get("id")) : null;
  const code = str(fd, "code").toUpperCase();
  const cat = str(fd, "category");
  const eff = str(fd, "effective");
  if (!/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(code) || str(fd, "title").length < 3 || !(CATEGORIES as readonly string[]).includes(cat)) redirect("/policies?view=manage&err=1");
  const f = fd.get("file");
  try {
    await tx(async (c) => {
      const fileId = f instanceof File && f.size ? await storeFile(c, f, { visibility: "public", employeeId: null, by: u.id }) : null;
      const vals = [code, str(fd, "title"), str(fd, "title_ar"), cat, str(fd, "summary"), str(fd, "body"), isDay(eff) ? eff : ymd(new Date()), fd.get("ack") === "on", fd.get("published") === "on"];
      if (id) {
        await c.query(`UPDATE policies SET code = $2, title = $3, title_ar = $4, category = $5, summary = $6, body = $7, effective_on = $8, requires_ack = $9, published = $10,
                         file_id = COALESCE($11, file_id), version = version + CASE WHEN $12 THEN 1 ELSE 0 END, updated_at = now() WHERE id = $1`,
          [id, ...vals, fileId, fd.get("bump") === "on"]);
      } else {
        await c.query(`INSERT INTO policies (code, title, title_ar, category, summary, body, effective_on, requires_ack, published, file_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [...vals, fileId]);
      }
    });
  } catch { redirect("/policies?view=manage&err=1"); }
  await audit(u.id, id ? "policy.update" : "policy.create", "policy", id ?? code);
  redirect("/policies?view=manage&msg=1");
}

type Policy = { id: string; code: string; title: string; title_ar: string; category: string; version: number; summary: string; body: string; file_id: string | null; effective_on: Date; requires_ack: boolean; published: boolean; acked: boolean };

export default async function PoliciesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const manage = can(u.role, "policies.manage");
  const view = sp.view === "manage" && manage ? "manage" : "read";
  const tabs = [{ key: "read", href: "/policies", label: t("pol.tab_read") }, ...(manage ? [{ key: "manage", href: "/policies?view=manage", label: t("pol.tab_manage") }] : [])];
  const flash = <Flash msg={sp.msg ? t("common.saved") : undefined} err={sp.err ? t("common.error") : undefined} />;
  const list = await q<Policy>(
    `SELECT p.*, EXISTS (SELECT 1 FROM policy_acks a WHERE a.policy_id = p.id AND a.version = p.version AND a.employee_id = $1) AS acked
       FROM policies p WHERE p.published OR $2 ORDER BY p.category, p.title`, [u.employeeId, view === "manage"]);

  if (view === "read") {
    const term = (sp.q ?? "").trim().toLowerCase();
    const shown = list.filter((p) => p.published && (!term || `${p.code} ${p.title} ${p.title_ar} ${p.summary}`.toLowerCase().includes(term)));
    const pending = shown.filter((p) => p.requires_ack && !p.acked).length;
    const open = sp.open ? list.find((p) => p.id === sp.open && p.published) : null;
    return (
      <div>
        <PageHead title={t("nav.policies")} sub={t("pol.sub")} />
        <Tabs items={tabs} active="read" />
        {flash}
        {u.employeeId && pending > 0 && <p className="mb-4 rounded-md bg-warn-wash p-3 text-sm">{t("pol.pending", { n: pending })}</p>}
        <form className="mb-4 flex gap-2"><input name="q" defaultValue={sp.q} placeholder={t("common.search")} className="max-w-sm" /><Button kind="secondary">{t("common.search")}</Button></form>
        {open && (
          <Card title={`${pick(locale, open.title, open.title_ar)} · v${open.version}`} actions={<Link href="/policies" className="text-sm text-ink-2">✕</Link>}>
            <p className="mb-2 text-xs text-ink-2">{t("pol.effective")} {ymd(open.effective_on)} · {t(`pol.cat.${open.category}` as Key)}</p>
            {open.body && <div className="prose max-w-none whitespace-pre-wrap text-sm leading-relaxed">{open.body}</div>}
            {open.file_id && <p className="mt-3"><a className="text-accent" href={`/api/files/${open.file_id}`} target="_blank">{t("pol.open_file")} ↗</a> · <a className="text-accent" href={`/api/files/${open.file_id}?download=1`}>{t("common.download")}</a></p>}
            {u.employeeId && open.requires_ack && (open.acked ? <p className="mt-4"><Badge tone="good">✓ {t("pol.acked")}</Badge></p> :
              <form action={acknowledge} className="mt-4 border-t border-wash pt-4"><input type="hidden" name="id" value={open.id} /><p className="mb-2 text-sm">{t("pol.ack_text")}</p><Button>{t("pol.ack")}</Button></form>)}
          </Card>)}
        {shown.length === 0 ? <Empty>{t("common.empty")}</Empty> : CATEGORIES.filter((c) => shown.some((p) => p.category === c)).map((cat) => (
          <Card key={cat} title={t(`pol.cat.${cat}` as Key)}>
            <table><tbody>{shown.filter((p) => p.category === cat).map((p) => (
              <tr key={p.id}><td className="w-28 text-xs text-ink-2">{p.code}</td>
                <td><Link className="font-medium text-accent" href={`/policies?open=${p.id}`}>{pick(locale, p.title, p.title_ar)}</Link><div className="text-xs text-ink-2">{p.summary}</div></td>
                <td className="text-xs text-ink-2">v{p.version} · {ymd(p.effective_on)}</td>
                <td>{p.requires_ack && u.employeeId ? (p.acked ? <Badge tone="good">✓ {t("pol.acked")}</Badge> : <Badge tone="warn">{t("pol.to_ack")}</Badge>) : null}</td></tr>))}</tbody></table>
          </Card>))}
      </div>
    );
  }

  const staff = await one<{ n: string }>("SELECT count(*)::text AS n FROM employees WHERE status = 'active'");
  const acks = await q<{ policy_id: string; n: string }>(
    `SELECT a.policy_id::text, count(*)::text AS n FROM policy_acks a JOIN policies p ON p.id = a.policy_id AND p.version = a.version
       JOIN employees e ON e.id = a.employee_id AND e.status = 'active' GROUP BY 1`);
  const edit = sp.edit ? list.find((p) => p.id === sp.edit) : null;
  return (
    <div>
      <PageHead title={t("nav.policies")} />
      <Tabs items={tabs} active="manage" />
      {flash}
      <Card>
        {list.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
          <table><thead><tr><th>{t("common.code")}</th><th>{t("common.title")}</th><th>{t("common.type")}</th><th>v</th><th>{t("pol.ack_rate")}</th><th>{t("common.status")}</th><th /></tr></thead>
            <tbody>{list.map((p) => {
              const n = Number(acks.find((a) => a.policy_id === p.id)?.n ?? 0);
              return (
                <tr key={p.id}><td className="text-xs">{p.code}</td><td>{pick(locale, p.title, p.title_ar)}</td><td>{t(`pol.cat.${p.category}` as Key)}</td><td className="num">{p.version}</td>
                  <td className="num">{p.requires_ack ? `${n} / ${staff?.n} (${Number(staff?.n) ? Math.round((n / Number(staff?.n)) * 100) : 0}%)` : "–"}</td>
                  <td><Badge tone={p.published ? "good" : "warn"}>{p.published ? t("pol.published") : t("pol.draft")}</Badge></td>
                  <td><Link className="text-accent text-sm" href={`/policies?view=manage&edit=${p.id}#form`}>{t("common.edit")}</Link></td></tr>);
            })}</tbody></table>)}
      </Card>
      <Card title={edit ? `${t("common.edit")} · ${edit.code}` : t("pol.new")}>
        <form id="form" action={savePolicy} className="space-y-3" encType="multipart/form-data" key={edit?.id ?? "new"}>
          {edit && <input type="hidden" name="id" value={edit.id} />}
          <Grid cols={4}>
            <Field label={t("common.code")}><input name="code" required defaultValue={edit?.code} pattern="[A-Za-z0-9][A-Za-z0-9-]{1,19}" /></Field>
            <Field label={t("common.title")}><input name="title" required defaultValue={edit?.title} /></Field>
            <Field label={t("common.title_ar")}><input name="title_ar" dir="rtl" defaultValue={edit?.title_ar} /></Field>
            <Field label={t("common.type")}><select name="category" defaultValue={edit?.category ?? "policy"}>{CATEGORIES.map((c) => <option key={c} value={c}>{t(`pol.cat.${c}` as Key)}</option>)}</select></Field>
            <Field label={t("pol.effective")}><input type="date" name="effective" defaultValue={edit ? ymd(edit.effective_on) : undefined} /></Field>
            <Field label={t("common.file")} className="md:col-span-3"><input type="file" name="file" accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg" /></Field>
          </Grid>
          <Field label={t("pol.summary")}><input name="summary" defaultValue={edit?.summary} /></Field>
          <Field label={t("pol.body")}><textarea name="body" rows={10} defaultValue={edit?.body} /></Field>
          <div className="flex flex-wrap gap-6 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" name="ack" defaultChecked={edit?.requires_ack ?? true} /> {t("pol.requires_ack")}</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="published" defaultChecked={edit?.published ?? true} /> {t("pol.published")}</label>
            {edit && <label className="flex items-center gap-2"><input type="checkbox" name="bump" /> {t("pol.new_version")}</label>}
          </div>
          <Button>{t("common.save")}</Button>
        </form>
      </Card>
    </div>
  );
}
