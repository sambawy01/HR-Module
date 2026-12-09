import Link from "next/link";
import type { ReactNode } from "react";
import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { randomBytes } from "node:crypto";
import { audit, canActOn, requireUser, type User } from "@/lib/auth/session";
import { can, ROLES, isRole } from "@/lib/auth/roles";
import { hashPassword } from "@/lib/auth/password";
import { one, q, tx, ymd } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, Empty, Field, Flash, Grid, PageHead, Stat, Stats, Tabs } from "@/components/ui";
import { money, optStr, str } from "@/lib/format";
import { isDay, addDays, addMonths } from "@/lib/time";
import { parseAmountToMinor } from "@/lib/payroll/money";
import { CONTRACT_KINDS, contractAlerts, contractProblems, type ContractKind } from "@/lib/hr/contracts";
import { annualBalance, rulesOn, storeFile, today } from "@/lib/hr/store";
import { FaceEnrol } from "./face-enrol";

async function access(u: User, id: number): Promise<"self" | "view" | "edit" | null> {
  if (can(u.role, "people.edit")) return "edit";
  if (u.employeeId === id) return "self";
  if (can(u.role, "people.view_all") || (can(u.role, "team.view") && (await canActOn(u, id)))) return "view";
  return null;
}

const back = (id: number, tab: string, k: "msg" | "err" = "msg", v = "1") => `/people/${id}?tab=${tab}&${k}=${encodeURIComponent(v)}`;

async function updatePerson(fd: FormData) {
  "use server";
  const u = await requireUser("people.edit");
  const id = Number(fd.get("id"));
  const birth = str(fd, "birth");
  try {
    await q(`UPDATE employees SET name = $2, name_ar = $3, email = $4, phone = $5, national_id = $6, birth_date = $7, gender = $8, marital_status = $9,
               address = $10, emergency_contact_name = $11, emergency_contact_phone = $12, military_status = $13, education = $14,
               site_id = $15, department_id = $16, job_id = $17, manager_id = $18, device_pin = $19, field_staff = $20, disabled = $21,
               payout_method = $22, bank_name = $23, bank_account = $24, wallet_number = $25, si_enrolled = $26, si_number = $27, updated_at = now()
             WHERE id = $1`,
      [id, str(fd, "name"), str(fd, "name_ar"), optStr(fd, "email")?.toLowerCase() ?? null, optStr(fd, "phone"), optStr(fd, "national_id"), isDay(birth) ? birth : null,
        optStr(fd, "gender"), optStr(fd, "marital"), str(fd, "address"), str(fd, "ec_name"), str(fd, "ec_phone"), str(fd, "military"), str(fd, "education"),
        Number(fd.get("site")), Number(fd.get("dept")) || null, Number(fd.get("job")) || null, Number(fd.get("manager")) || null, Number(fd.get("pin")) || null,
        fd.get("field") === "on", fd.get("disabled") === "on", ["bank", "wallet", "cash"].includes(str(fd, "payout")) ? str(fd, "payout") : "bank",
        str(fd, "bank_name"), str(fd, "bank_account"), str(fd, "wallet"), fd.get("si") === "on", str(fd, "si_number")]);
  } catch { redirect(back(id, "overview", "err", "save")); }
  await audit(u.id, "employee.update", "employee", id);
  redirect(back(id, "overview"));
}

async function setStatus(fd: FormData) {
  "use server";
  const u = await requireUser("people.edit");
  const id = Number(fd.get("id")), to = str(fd, "to"), day = str(fd, "day");
  if (!["active", "suspended", "left"].includes(to) || (to === "left" && !isDay(day))) redirect(back(id, "overview", "err", "save"));
  await tx(async (c) => {
    await c.query("UPDATE employees SET status = $2, termination_date = CASE WHEN $2 = 'left' THEN $3::date ELSE NULL END, updated_at = now() WHERE id = $1", [id, to, isDay(day) ? day : null]);
    if (to !== "active") await c.query("UPDATE users SET active = false, session_version = session_version + 1 WHERE employee_id = $1", [id]);
    else await c.query("UPDATE users SET active = true WHERE employee_id = $1", [id]);
  });
  await audit(u.id, `employee.${to}`, "employee", id, { day });
  redirect(back(id, "overview"));
}

/** A raise, promotion or renewal is a new contract row from a date; history stays. */
async function addContract(fd: FormData) {
  "use server";
  const u = await requireUser("people.edit");
  const id = Number(fd.get("id"));
  const kind = str(fd, "kind") as ContractKind, starts = str(fd, "starts"), ends = optStr(fd, "ends");
  let pay: bigint;
  try { pay = parseAmountToMinor(str(fd, "pay")); } catch { redirect(back(id, "contract", "err", "pay")); }
  if (!isDay(starts) || !CONTRACT_KINDS.includes(kind)) redirect(back(id, "contract", "err", "save"));
  const rules = await rulesOn(starts);
  const prior = await q<{ starts_on: Date; probation_ends_on: Date | null; job_id: string | null }>("SELECT starts_on, probation_ends_on, job_id FROM contracts WHERE employee_id = $1", [id]);
  const jobId = Number(fd.get("job")) || null;
  const probation = fd.get("probation") === "on" ? addDays(addMonths(starts, rules.probationMaxMonths), -1) : null;
  const problems = contractProblems(rules, { kind, startsOn: starts, endsOn: ends, probationEndsOn: probation, fixedTermReason: str(fd, "reason"), weeklyHours: Number(fd.get("hours")) || 48, jobId },
    prior.map((p) => ({ startsOn: ymd(p.starts_on), probationEndsOn: p.probation_ends_on ? ymd(p.probation_ends_on) : null, jobId: p.job_id ? Number(p.job_id) : null })));
  if (problems.length) redirect(back(id, "contract", "err", problems[0]));
  try {
    await tx(async (c) => {
      const r = await c.query<{ id: string }>(`INSERT INTO contracts (employee_id, kind, starts_on, ends_on, probation_ends_on, notice_days, weekly_hours, fixed_term_reason, pay_type, base_pay_minor, insured_wage_minor, job_id, note, created_by)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [id, kind, starts, ends, probation, Number(fd.get("notice")) || 60, Number(fd.get("hours")) || 48, str(fd, "reason"),
          ["monthly", "daily", "hourly"].includes(str(fd, "pay_type")) ? str(fd, "pay_type") : "monthly", pay!.toString(),
          str(fd, "insured") ? parseAmountToMinor(str(fd, "insured")).toString() : null, jobId, str(fd, "note"), u.id]);
      // Allowances carry over from the contract it replaces.
      await c.query(`INSERT INTO contract_allowances (contract_id, code, name, name_ar, amount_minor, taxable, insurable)
                     SELECT $2, code, name, name_ar, amount_minor, taxable, insurable FROM contract_allowances
                      WHERE contract_id = (SELECT id FROM contracts WHERE employee_id = $1 AND starts_on < $3 ORDER BY starts_on DESC LIMIT 1)`, [id, r.rows[0].id, starts]);
      if (jobId) await c.query("UPDATE employees SET job_id = $2 WHERE id = $1 AND $3::date <= CURRENT_DATE", [id, jobId, starts]);
    });
  } catch { redirect(back(id, "contract", "err", "save")); }
  await audit(u.id, "contract.add", "employee", id, { starts });
  redirect(back(id, "contract"));
}

async function addAllowance(fd: FormData) {
  "use server";
  const u = await requireUser("people.edit");
  const id = Number(fd.get("id")), contract = Number(fd.get("contract"));
  try {
    await q(`INSERT INTO contract_allowances (contract_id, code, name, name_ar, amount_minor, taxable, insurable)
             SELECT $1,$2,$3,$4,$5,$6,$7 WHERE EXISTS (SELECT 1 FROM contracts WHERE id = $1 AND employee_id = $8)`,
      [contract, str(fd, "code").toUpperCase(), str(fd, "name"), str(fd, "name_ar"), parseAmountToMinor(str(fd, "amount")).toString(), fd.get("taxable") === "on", fd.get("insurable") === "on", id]);
  } catch { redirect(back(id, "contract", "err", "save")); }
  await audit(u.id, "allowance.add", "contract", contract);
  redirect(back(id, "contract"));
}

async function removeAllowance(fd: FormData) {
  "use server";
  const u = await requireUser("people.edit");
  const id = Number(fd.get("id"));
  await q("DELETE FROM contract_allowances a USING contracts c WHERE a.id = $1 AND c.id = a.contract_id AND c.employee_id = $2", [Number(fd.get("allowance")), id]);
  await audit(u.id, "allowance.remove", "employee", id);
  redirect(back(id, "contract"));
}

/** HR uploads anything; an employee uploads their own soft copies, which HR then verifies. */
async function uploadDoc(fd: FormData) {
  "use server";
  const u = await requireUser();
  const id = Number(fd.get("id"));
  const a = await access(u, id);
  if (a !== "edit" && a !== "self") redirect(back(id, "documents", "err", "save"));
  const f = fd.get("file");
  const type = str(fd, "type"), exp = str(fd, "expires");
  if (!(f instanceof File) || !f.size) redirect(back(id, "documents", "err", "file"));
  try {
    await tx(async (c) => {
      const fileId = await storeFile(c, f as File, { visibility: "employee", employeeId: id, by: u.id });
      await c.query(`INSERT INTO employee_documents (employee_id, doc_type, file_id, expires_on, note, uploaded_by, verified_by, verified_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7, CASE WHEN $7::bigint IS NULL THEN NULL ELSE now() END)`,
        [id, type, fileId, isDay(exp) ? exp : null, str(fd, "note"), u.id, a === "edit" ? u.id : null]);
      if (type === "photo") await c.query("UPDATE employees SET photo_file_id = $2 WHERE id = $1", [id, fileId]);
    });
  } catch (e) { redirect(back(id, "documents", "err", e instanceof Error && e.message.startsWith("file_") ? e.message : "save")); }
  await audit(u.id, "document.upload", "employee", id, { type });
  redirect(back(id, "documents"));
}

async function docAction(fd: FormData) {
  "use server";
  const u = await requireUser("people.edit");
  const id = Number(fd.get("id")), doc = Number(fd.get("doc"));
  if (fd.get("op") === "verify") await q("UPDATE employee_documents SET verified_by = $3, verified_at = now() WHERE id = $1 AND employee_id = $2", [doc, id, u.id]);
  if (fd.get("op") === "delete") await q("DELETE FROM files WHERE id = (SELECT file_id FROM employee_documents WHERE id = $1 AND employee_id = $2)", [doc, id]);
  await audit(u.id, `document.${fd.get("op")}`, "employee", id, { doc });
  redirect(back(id, "documents"));
}

async function loginAction(fd: FormData) {
  "use server";
  const u = await requireUser("people.edit");
  const id = Number(fd.get("id"));
  const op = str(fd, "op");
  const role = str(fd, "role");
  // Only an admin hands out roles above employee.
  if (op === "role" && (!isRole(role) || (role !== "employee" && !can(u.role, "settings.manage")))) redirect(back(id, "access", "err", "role"));
  const temp = `Hr-${randomBytes(4).toString("hex")}!`;
  try {
    if (op === "create") {
      const e = await one<{ email: string | null; name: string }>("SELECT email, name FROM employees WHERE id = $1", [id]);
      if (!e?.email) redirect(back(id, "access", "err", "no_email"));
      await q("INSERT INTO users (email, name, password_hash, role, employee_id) VALUES ($1,$2,$3,'employee',$4)", [e.email.toLowerCase(), e.name, await hashPassword(temp), id]);
    }
    if (op === "reset") await q("UPDATE users SET password_hash = $2, session_version = session_version + 1, failed_logins = 0, locked_until = NULL WHERE employee_id = $1", [id, await hashPassword(temp)]);
    if (op === "role") await q("UPDATE users SET role = $2, session_version = session_version + 1 WHERE employee_id = $1", [id, role]);
  } catch (e) { if (e instanceof Error && e.message === "NEXT_REDIRECT") throw e; redirect(back(id, "access", "err", "save")); }
  await audit(u.id, `login.${op}`, "employee", id, op === "role" ? { role } : {});
  if (op === "create" || op === "reset") (await cookies()).set("hr_temp_pw", `${id}:${temp}`, { httpOnly: true, sameSite: "strict", path: "/people", maxAge: 300, secure: process.env.COOKIE_SECURE !== "0" && process.env.NODE_ENV === "production" });
  redirect(back(id, "access"));
}

type Emp = {
  id: string; code: string; name: string; name_ar: string; email: string | null; phone: string | null; national_id: string | null; birth_date: Date | null; gender: string | null;
  marital_status: string | null; nationality: string; address: string; emergency_contact_name: string; emergency_contact_phone: string; military_status: string; education: string;
  photo_file_id: string | null; hire_date: Date; termination_date: Date | null; site_id: string; department_id: string | null; job_id: string | null; manager_id: string | null;
  device_pin: number | null; status: string; field_staff: boolean; disabled: boolean; payout_method: string; bank_name: string; bank_account: string; wallet_number: string;
  si_enrolled: boolean; si_number: string; site: string; dept: string | null; dept_ar: string | null; job: string | null; job_ar: string | null; manager: string | null; manager_ar: string | null;
};

export default async function ProfilePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const id = Number((await params).id);
  const sp = await searchParams;
  if (!Number.isSafeInteger(id)) notFound();
  const a = await access(u, id);
  if (!a) redirect("/?denied=1");
  const e = await one<Emp>(
    `SELECT e.*, s.code AS site, d.name AS dept, d.name_ar AS dept_ar, j.title AS job, j.title_ar AS job_ar, m.name AS manager, m.name_ar AS manager_ar
       FROM employees e JOIN sites s ON s.id = e.site_id LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN jobs j ON j.id = e.job_id
       LEFT JOIN employees m ON m.id = e.manager_id WHERE e.id = $1`, [id]);
  if (!e) notFound();
  const edit = a === "edit";
  const seePay = edit || a === "self" || can(u.role, "payroll.view");
  const tab = sp.tab ?? "overview";
  const tabs = [
    { key: "overview", href: `/people/${id}`, label: t("people.tab_overview") },
    ...(seePay ? [{ key: "contract", href: `/people/${id}?tab=contract`, label: t("people.tab_contract") }] : []),
    ...(edit || a === "self" ? [{ key: "documents", href: `/people/${id}?tab=documents`, label: t("people.tab_documents") }] : []),
    { key: "time", href: `/people/${id}?tab=time`, label: t("people.tab_time") },
    ...(edit ? [{ key: "access", href: `/people/${id}?tab=access`, label: t("people.tab_access") }] : []),
  ];
  const tempCookie = (await cookies()).get("hr_temp_pw")?.value;
  const temp = edit && tempCookie?.startsWith(`${id}:`) ? tempCookie.slice(String(id).length + 1) : null;
  const errKey = sp.err ? (sp.err.startsWith("file_") ? `people.err.${sp.err}` : ["save", "pay", "no_email", "role", "file"].includes(sp.err) ? `people.err.${sp.err}` : `contract.err.${sp.err}`) : null;
  const rules = await rulesOn(today());
  const year = Number(today().slice(0, 4));
  const contracts = seePay ? await q<{ id: string; kind: string; starts_on: Date; ends_on: Date | null; probation_ends_on: Date | null; notice_days: number; weekly_hours: string; pay_type: string; base_pay_minor: string; insured_wage_minor: string | null; currency: string; note: string; job: string | null; job_ar: string | null }>(
    "SELECT c.*, j.title AS job, j.title_ar AS job_ar FROM contracts c LEFT JOIN jobs j ON j.id = c.job_id WHERE c.employee_id = $1 ORDER BY c.starts_on DESC", [id]) : [];
  const current = contracts.find((c) => ymd(c.starts_on) <= today()) ?? contracts[0];
  const alerts = current ? contractAlerts({ startsOn: ymd(current.starts_on), endsOn: current.ends_on ? ymd(current.ends_on) : null, probationEndsOn: current.probation_ends_on ? ymd(current.probation_ends_on) : null }, today()) : [];
  const balance = await annualBalance(id, year);

  const header = (
    <div className="mb-4 flex items-center gap-4">
      {e.photo_file_id ? <img src={`/api/files/${e.photo_file_id}`} alt="" className="h-16 w-16 rounded-full object-cover" /> :
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-accent-wash text-xl font-semibold text-accent">{e.name.slice(0, 1)}</div>}
      <div>
        <h1 className="text-xl font-semibold">{pick(locale, e.name, e.name_ar)}</h1>
        <p className="text-sm text-ink-2">{e.code} · {e.job ? pick(locale, e.job, e.job_ar) : "–"} · {e.dept ? pick(locale, e.dept, e.dept_ar) : "–"} · {e.site}</p>
        <div className="mt-1 flex gap-1">{e.status !== "active" && <Badge tone="bad">{t(`people.status.${e.status}` as Key)}</Badge>}
          {alerts.map((x) => <Badge key={x.kind} tone="warn">{t(`contract.alert.${x.kind}` as Key, { day: x.on })}</Badge>)}</div>
      </div>
      {a !== "self" && <Link href="/people" className="ms-auto text-sm text-accent"><span className="inline-block rtl:rotate-180">←</span> {t("nav.people")}</Link>}
    </div>
  );
  const flash = <Flash msg={sp.msg ? t("common.saved") : undefined} err={errKey ? t(errKey as Key) : undefined} />;

  if (tab === "contract" && seePay) {
    const allowances = current ? await q<{ id: string; code: string; name: string; name_ar: string; amount_minor: string; taxable: boolean; insurable: boolean }>("SELECT * FROM contract_allowances WHERE contract_id = $1 ORDER BY code", [current.id]) : [];
    const jobs = edit ? await q<{ id: string; title: string; title_ar: string }>("SELECT id, title, title_ar FROM jobs WHERE active ORDER BY title") : [];
    return (
      <div>{header}<Tabs items={tabs} active="contract" />{flash}
        {current && <Stats>
          <Stat label={t("contract.current")} value={t(`contract.kind.${current.kind}` as Key)} hint={`${t("common.from")} ${ymd(current.starts_on)}${current.ends_on ? ` ${t("common.to")} ${ymd(current.ends_on)}` : ""}`} />
          <Stat label={t("contract.base_pay")} value={money(current.base_pay_minor)} hint={`${current.currency} · ${t(`contract.${current.pay_type}` as Key)}`} />
          <Stat label={t("contract.allowances")} value={money(allowances.reduce((s, x) => s + BigInt(x.amount_minor), BigInt(0)))} />
          <Stat label={t("contract.probation")} value={current.probation_ends_on ? ymd(current.probation_ends_on) : "–"} />
        </Stats>}
        <Card title={t("contract.allowances")}>
          {allowances.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
            <table><thead><tr><th>{t("common.code")}</th><th>{t("common.name")}</th><th>{t("common.amount")}</th><th>{t("contract.taxable")}</th><th>{t("contract.insurable")}</th>{edit && <th />}</tr></thead>
              <tbody>{allowances.map((x) => (
                <tr key={x.id}><td className="text-xs">{x.code}</td><td>{pick(locale, x.name, x.name_ar)}</td><td className="num">{money(x.amount_minor)}</td><td>{x.taxable ? "✓" : "–"}</td><td>{x.insurable ? "✓" : "–"}</td>
                  {edit && <td><form action={removeAllowance}><input type="hidden" name="id" value={id} /><input type="hidden" name="allowance" value={x.id} /><Button kind="secondary">✕</Button></form></td>}</tr>))}</tbody></table>)}
          {edit && current && (
            <form action={addAllowance} className="mt-4 flex flex-wrap items-end gap-2 border-t border-wash pt-4">
              <input type="hidden" name="id" value={id} /><input type="hidden" name="contract" value={current.id} />
              <Field label={t("common.code")}><input name="code" required pattern="[A-Za-z0-9_]{1,20}" className="w-28" placeholder="TRANSPORT" /></Field>
              <Field label={t("common.name")}><input name="name" required /></Field>
              <Field label={t("common.name_ar")}><input name="name_ar" dir="rtl" /></Field>
              <Field label={t("common.amount")}><input name="amount" required inputMode="decimal" className="w-28" /></Field>
              <label className="flex items-center gap-1 pb-2 text-sm"><input type="checkbox" name="taxable" defaultChecked /> {t("contract.taxable")}</label>
              <label className="flex items-center gap-1 pb-2 text-sm"><input type="checkbox" name="insurable" /> {t("contract.insurable")}</label>
              <Button>{t("common.add")}</Button>
            </form>)}
        </Card>
        <Card title={t("contract.history")}>
          {contracts.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
            <table><thead><tr><th>{t("common.from")}</th><th>{t("common.to")}</th><th>{t("common.type")}</th><th>{t("people.job")}</th><th>{t("contract.base_pay")}</th><th>{t("contract.hours")}</th><th>{t("common.note")}</th></tr></thead>
              <tbody>{contracts.map((c) => (
                <tr key={c.id} className={c.id === current?.id ? "font-medium" : ""}><td className="num">{ymd(c.starts_on)}</td><td className="num">{c.ends_on ? ymd(c.ends_on) : "–"}</td>
                  <td>{t(`contract.kind.${c.kind}` as Key)}</td><td>{c.job ? pick(locale, c.job, c.job_ar) : "–"}</td><td className="num">{money(c.base_pay_minor)}</td><td className="num">{Number(c.weekly_hours)}</td><td className="text-xs">{c.note}</td></tr>))}</tbody></table>)}
        </Card>
        {edit && (
          <Card title={t("contract.new")}>
            <p className="mb-3 text-xs text-ink-2">{t("contract.new_hint")}</p>
            <form action={addContract} className="space-y-3">
              <input type="hidden" name="id" value={id} />
              <Grid cols={4}>
                <Field label={t("common.type")}><select name="kind" defaultValue={current?.kind}>{CONTRACT_KINDS.map((k) => <option key={k} value={k}>{t(`contract.kind.${k}` as Key)}</option>)}</select></Field>
                <Field label={t("common.from")}><input type="date" name="starts" required /></Field>
                <Field label={t("contract.ends")}><input type="date" name="ends" /></Field>
                <Field label={t("contract.reason")}><input name="reason" /></Field>
                <Field label={t("people.job")}><select name="job" defaultValue={e.job_id ?? ""}><option value="">—</option>{jobs.map((j) => <option key={j.id} value={j.id}>{pick(locale, j.title, j.title_ar)}</option>)}</select></Field>
                <Field label={t("contract.pay_type")}><select name="pay_type" defaultValue={current?.pay_type}><option value="monthly">{t("contract.monthly")}</option><option value="daily">{t("contract.daily")}</option><option value="hourly">{t("contract.hourly")}</option></select></Field>
                <Field label={t("contract.base_pay")}><input name="pay" required inputMode="decimal" defaultValue={current ? (Number(current.base_pay_minor) / 100).toFixed(2) : ""} /></Field>
                <Field label={t("contract.insured_wage")}><input name="insured" inputMode="decimal" /></Field>
                <Field label={t("contract.hours")}><input name="hours" type="number" step="0.5" defaultValue={current ? Number(current.weekly_hours) : 48} /></Field>
                <Field label={t("contract.notice")}><input name="notice" type="number" defaultValue={current?.notice_days ?? 60} /></Field>
                <Field label={t("common.note")} className="md:col-span-2"><input name="note" placeholder={t("contract.note_hint")} /></Field>
              </Grid>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="probation" /> {t("contract.with_probation")}</label>
              <Button>{t("common.save")}</Button>
            </form>
          </Card>)}
      </div>
    );
  }

  if (tab === "documents" && (edit || a === "self")) {
    const types = (await q<{ code: string; name: string; name_ar: string; required: boolean; has_expiry: boolean }>("SELECT * FROM document_types ORDER BY sort, code"))
      .map((ty) => (ty.code === "military_status" && e.gender === "female" ? { ...ty, required: false } : ty));
    const docs = await q<{ id: string; doc_type: string; file_id: string; filename: string; size_bytes: number; expires_on: Date | null; note: string; verified_at: Date | null; created_at: Date }>(
      "SELECT d.*, f.filename, f.size_bytes FROM employee_documents d JOIN files f ON f.id = d.file_id WHERE d.employee_id = $1 ORDER BY d.created_at DESC", [id]);
    const soon = addDays(today(), 30);
    return (
      <div>{header}<Tabs items={tabs} active="documents" />{flash}
        <Card title={t("docs.checklist")}>
          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">{types.map((ty) => {
            const have = docs.filter((d) => d.doc_type === ty.code);
            const expired = have.length > 0 && have.every((d) => d.expires_on && ymd(d.expires_on) < today());
            return (
              <div key={ty.code} className="flex items-center justify-between rounded-md border border-wash px-3 py-2 text-sm">
                <span>{pick(locale, ty.name, ty.name_ar)} {ty.required && <span className="text-bad">*</span>}</span>
                {have.length === 0 ? <Badge tone={ty.required ? "bad" : "plain"}>{t("docs.missing")}</Badge> : expired ? <Badge tone="bad">{t("docs.expired")}</Badge> : <Badge tone="good">✓</Badge>}
              </div>);
          })}</div>
        </Card>
        <Card title={t("docs.files")}>
          {docs.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
            <table><thead><tr><th>{t("common.type")}</th><th>{t("common.file")}</th><th>{t("docs.expires")}</th><th>{t("docs.verified")}</th><th /></tr></thead>
              <tbody>{docs.map((d) => {
                const ty = types.find((x) => x.code === d.doc_type);
                const exp = d.expires_on ? ymd(d.expires_on) : null;
                return (
                  <tr key={d.id}><td>{ty ? pick(locale, ty.name, ty.name_ar) : d.doc_type}<div className="text-xs text-ink-2">{d.note}</div></td>
                    <td><a className="text-accent" href={`/api/files/${d.file_id}`} target="_blank">{d.filename}</a> <span className="text-xs text-ink-2">({Math.ceil(d.size_bytes / 1024)} KB)</span>
                      {" · "}<a className="text-xs text-accent" href={`/api/files/${d.file_id}?download=1`}>{t("common.download")}</a></td>
                    <td className="num">{exp ? <Badge tone={exp < today() ? "bad" : exp <= soon ? "warn" : "plain"}>{exp}</Badge> : "–"}</td>
                    <td>{d.verified_at ? <Badge tone="good">✓</Badge> : <Badge tone="warn">{t("docs.pending")}</Badge>}</td>
                    <td>{edit && <form action={docAction} className="flex gap-1"><input type="hidden" name="id" value={id} /><input type="hidden" name="doc" value={d.id} />
                      {!d.verified_at && <Button kind="secondary" name="op" value="verify">{t("docs.verify")}</Button>}
                      <Button kind="danger" name="op" value="delete">✕</Button></form>}</td></tr>);
              })}</tbody></table>)}
          <form action={uploadDoc} encType="multipart/form-data" className="mt-4 flex flex-wrap items-end gap-2 border-t border-wash pt-4">
            <input type="hidden" name="id" value={id} />
            <Field label={t("common.type")}><select name="type">{types.map((ty) => <option key={ty.code} value={ty.code}>{pick(locale, ty.name, ty.name_ar)}</option>)}</select></Field>
            <Field label={t("common.file")} hint={t("docs.file_hint")}><input type="file" name="file" required accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx" /></Field>
            <Field label={t("docs.expires")}><input type="date" name="expires" /></Field>
            <Field label={t("common.note")}><input name="note" /></Field>
            <Button>{t("docs.upload")}</Button>
          </form>
        </Card>
      </div>
    );
  }

  if (tab === "time") {
    const from = `${year}-01-01`;
    const att = await one<{ present: string; absent: string; late: string; late_min: string; ot: string }>(
      `SELECT count(*) FILTER (WHERE status = 'present')::text AS present, count(*) FILTER (WHERE status = 'absent' AND NOT waived)::text AS absent,
              count(*) FILTER (WHERE late_minutes > 0 AND NOT waived)::text AS late, coalesce(sum(late_minutes) FILTER (WHERE NOT waived), 0)::text AS late_min,
              coalesce(sum(overtime_day_minutes + overtime_night_minutes), 0)::text AS ot
         FROM attendance_days WHERE employee_id = $1 AND day BETWEEN $2 AND $3`, [id, from, today()]);
    const leaves = await q<{ id: string; code: string; name: string; name_ar: string; from_day: Date; to_day: Date; days: string; status: string }>(
      `SELECT r.id, t.code, t.name, t.name_ar, r.starts_on AS from_day, r.ends_on AS to_day, r.days, r.status FROM leave_requests r JOIN leave_types t ON t.code = r.leave_code
        WHERE r.employee_id = $1 ORDER BY r.starts_on DESC LIMIT 20`, [id]);
    return (
      <div>{header}<Tabs items={tabs} active="time" />{flash}
        <Stats>
          <Stat label={t("leave.balance")} value={balance} hint={t("leave.days")} />
          <Stat label={t("people.present_ytd")} value={att?.present ?? 0} />
          <Stat label={t("people.absent_ytd")} value={att?.absent ?? 0} tone={Number(att?.absent) > 0 ? "warn" : undefined} />
          <Stat label={t("people.late_ytd")} value={att?.late ?? 0} hint={`${att?.late_min ?? 0} ${t("common.minutes")}`} />
          <Stat label={t("people.ot_ytd")} value={`${Math.round(Number(att?.ot ?? 0) / 60)} h`} />
        </Stats>
        <Card title={t("nav.leave")}>
          {leaves.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
            <table><tbody>{leaves.map((l) => (
              <tr key={l.id}><td>{pick(locale, l.name, l.name_ar)}</td><td className="num">{ymd(l.from_day)} – {ymd(l.to_day)}</td><td className="num">{Number(l.days)}</td>
                <td><Badge tone={l.status === "approved" ? "good" : l.status === "pending" ? "warn" : "plain"}>{t(`status.${l.status}` as Key)}</Badge></td></tr>))}</tbody></table>)}
        </Card>
      </div>
    );
  }

  if (tab === "access" && edit) {
    const login = await one<{ email: string; role: string; active: boolean; last_login_at: Date | null; locked_until: Date | null }>("SELECT email, role, active, last_login_at, locked_until FROM users WHERE employee_id = $1", [id]);
    const face = await one<{ enrolled_at: Date; samples: number }>("SELECT enrolled_at, samples FROM face_profiles WHERE employee_id = $1", [id]);
    const consents = await q<{ kind: string; recorded_at: Date; withdrawn_at: Date | null }>("SELECT kind, recorded_at, withdrawn_at FROM consents WHERE employee_id = $1 ORDER BY recorded_at DESC", [id]);
    const roles = can(u.role, "settings.manage") ? ROLES : (["employee"] as const);
    return (
      <div>{header}<Tabs items={tabs} active="access" />{flash}
        {temp && <div className="mb-4 rounded-md border border-warn bg-warn-wash p-4 text-sm"><p className="font-medium">{t("people.temp_pw")}</p><p className="num mt-1 text-lg select-all">{temp}</p><p className="mt-1 text-xs text-ink-2">{t("people.temp_pw_hint")}</p></div>}
        <Card title={t("people.login")}>
          {login ? (
            <div className="space-y-3">
              <p className="text-sm">{login.email} · <Badge tone="info">{t(`role.${login.role}` as Key)}</Badge> {!login.active && <Badge tone="bad">{t("people.inactive")}</Badge>}
                {login.locked_until && new Date(login.locked_until) > new Date() && <Badge tone="bad">{t("people.locked")}</Badge>}</p>
              <p className="text-xs text-ink-2">{t("people.last_login")}: {login.last_login_at ? new Date(login.last_login_at).toLocaleString(locale === "ar" ? "ar-EG" : "en-GB", { timeZone: "Africa/Cairo" }) : "–"}</p>
              <div className="flex flex-wrap gap-2">
                <form action={loginAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="op" value="reset" /><Button kind="secondary">{t("people.reset_pw")}</Button></form>
                <form action={loginAction} className="flex gap-2"><input type="hidden" name="id" value={id} /><input type="hidden" name="op" value="role" />
                  <select name="role" defaultValue={login.role}>{roles.map((r) => <option key={r} value={r}>{t(`role.${r}` as Key)}</option>)}</select><Button kind="secondary">{t("people.set_role")}</Button></form>
              </div>
            </div>
          ) : (
            <form action={loginAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="op" value="create" />
              <p className="mb-2 text-sm text-ink-2">{e.email ? t("people.no_login", { email: e.email }) : t("people.err.no_email")}</p>
              {e.email && <Button>{t("people.create_login")}</Button>}</form>)}
        </Card>
        <Card title={t("people.face")}>
          <p className="mb-3 text-sm">{face ? t("people.face_enrolled", { day: ymd(face.enrolled_at), n: face.samples }) : t("people.face_none")}</p>
          <FaceEnrol employeeId={id} enrolled={!!face} labels={{
            start: face ? t("people.face_redo") : t("people.face_start"), capture: t("people.face_capture"), consent: t("people.face_consent"), saving: t("common.saving"),
            done: t("people.face_done"), remove: t("people.face_remove"), noFace: t("clock.no_face"), error: t("common.error"), starting: t("clock.camera_starting"),
            noCamera: t("clock.no_camera"), ready: t("clock.camera_ready"), samples: t("people.face_samples"),
          }} />
          <p className="mt-3 text-xs text-ink-2">{t("people.face_privacy")}</p>
        </Card>
        <Card title={t("people.consents")}>
          {consents.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
            <table><tbody>{consents.map((c, i) => (
              <tr key={i}><td>{t(`consent.${c.kind}` as Key)}</td><td className="num text-xs">{ymd(c.recorded_at)}</td><td>{c.withdrawn_at ? <Badge>{t("people.withdrawn")} {ymd(c.withdrawn_at)}</Badge> : <Badge tone="good">{t("people.given")}</Badge>}</td></tr>))}</tbody></table>)}
        </Card>
      </div>
    );
  }

  // Overview
  const [sites, depts, jobs, managers] = edit ? await Promise.all([
    q<{ id: string; code: string; name: string }>("SELECT id, code, name FROM sites WHERE active ORDER BY code"),
    q<{ id: string; name: string; name_ar: string }>("SELECT id, name, name_ar FROM departments WHERE active ORDER BY name"),
    q<{ id: string; title: string; title_ar: string }>("SELECT id, title, title_ar FROM jobs WHERE active ORDER BY title"),
    q<{ id: string; name: string; name_ar: string }>("SELECT id, name, name_ar FROM employees WHERE status = 'active' AND id <> $1 ORDER BY name", [id]),
  ]) : [[], [], [], []];
  const d = (v: Date | null) => (v ? ymd(v) : "");
  const row = (label: string, value: ReactNode) => <div className="flex justify-between gap-4 border-b border-wash py-1.5 text-sm"><span className="text-ink-2">{label}</span><span className="text-end">{value || "–"}</span></div>;
  const mask = (s: string) => (s.length > 4 ? `•••• ${s.slice(-4)}` : s);

  if (!edit) return (
    <div>{header}<Tabs items={tabs} active="overview" />{flash}
      <div className="grid gap-4 md:grid-cols-2">
        <Card title={t("people.section_person")}>
          {row(t("common.email"), e.email)}{row(t("common.phone"), e.phone)}{row(t("people.birth"), d(e.birth_date))}
          {(a === "self" || can(u.role, "people.view_all")) && <>{row(t("people.national_id"), e.national_id ? mask(e.national_id) : "")}{row(t("people.address"), e.address)}{row(t("people.emergency"), [e.emergency_contact_name, e.emergency_contact_phone].filter(Boolean).join(" · "))}</>}
        </Card>
        <Card title={t("people.section_job")}>
          {row(t("people.hired"), d(e.hire_date))}{row(t("common.manager"), e.manager ? pick(locale, e.manager, e.manager_ar) : "")}{row(t("common.site"), e.site)}
          {row(t("leave.balance"), `${balance} ${t("leave.days")}`)}
          {a === "self" && <>{row(t("people.payout"), t(`people.payout.${e.payout_method}` as Key))}{row(t("people.bank_account"), e.bank_account ? mask(e.bank_account) : "")}</>}
        </Card>
      </div>
      {a === "self" && <p className="mt-2 text-sm text-ink-2">{t("people.self_change")} <Link className="text-accent" href="/requests">{t("nav.requests")} <span className="inline-block rtl:rotate-180">→</span></Link></p>}
    </div>
  );

  return (
    <div>{header}<Tabs items={tabs} active="overview" />{flash}
      <form action={updatePerson} className="space-y-4">
        <input type="hidden" name="id" value={id} />
        <Card title={t("people.section_person")}>
          <Grid cols={4}>
            <Field label={t("common.name")}><input name="name" required defaultValue={e.name} /></Field>
            <Field label={t("common.name_ar")}><input name="name_ar" dir="rtl" defaultValue={e.name_ar} /></Field>
            <Field label={t("people.national_id")}><input name="national_id" defaultValue={e.national_id ?? ""} pattern="[0-9]{14}|[A-Za-z0-9]{5,20}" /></Field>
            <Field label={t("people.birth")}><input name="birth" type="date" defaultValue={d(e.birth_date)} /></Field>
            <Field label={t("common.email")}><input name="email" type="email" defaultValue={e.email ?? ""} /></Field>
            <Field label={t("common.phone")}><input name="phone" defaultValue={e.phone ?? ""} /></Field>
            <Field label={t("people.gender")}><select name="gender" defaultValue={e.gender ?? ""}><option value="">—</option><option value="male">{t("people.male")}</option><option value="female">{t("people.female")}</option></select></Field>
            <Field label={t("people.marital")}><select name="marital" defaultValue={e.marital_status ?? ""}><option value="">—</option>{["single", "married", "divorced", "widowed"].map((m) => <option key={m} value={m}>{t(`people.marital.${m}` as Key)}</option>)}</select></Field>
            <Field label={t("people.address")} className="md:col-span-2"><input name="address" defaultValue={e.address} /></Field>
            <Field label={t("people.emergency_name")}><input name="ec_name" defaultValue={e.emergency_contact_name} /></Field>
            <Field label={t("people.emergency_phone")}><input name="ec_phone" defaultValue={e.emergency_contact_phone} /></Field>
            <Field label={t("people.military")}><input name="military" defaultValue={e.military_status} /></Field>
            <Field label={t("people.education")}><input name="education" defaultValue={e.education} /></Field>
          </Grid>
        </Card>
        <Card title={t("people.section_job")}>
          <Grid cols={4}>
            <Field label={t("common.site")}><select name="site" defaultValue={e.site_id}>{sites.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}</select></Field>
            <Field label={t("common.department")}><select name="dept" defaultValue={e.department_id ?? ""}><option value="">—</option>{depts.map((x) => <option key={x.id} value={x.id}>{pick(locale, x.name, x.name_ar)}</option>)}</select></Field>
            <Field label={t("people.job")}><select name="job" defaultValue={e.job_id ?? ""}><option value="">—</option>{jobs.map((x) => <option key={x.id} value={x.id}>{pick(locale, x.title, x.title_ar)}</option>)}</select></Field>
            <Field label={t("common.manager")}><select name="manager" defaultValue={e.manager_id ?? ""}><option value="">—</option>{managers.map((x) => <option key={x.id} value={x.id}>{pick(locale, x.name, x.name_ar)}</option>)}</select></Field>
            <Field label={t("people.device_pin")}><input name="pin" type="number" min={1} defaultValue={e.device_pin ?? ""} /></Field>
            <Field label={t("people.hired")}><input disabled value={d(e.hire_date)} /></Field>
          </Grid>
          <div className="mt-3 flex flex-wrap gap-6 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" name="field" defaultChecked={e.field_staff} /> {t("people.field_staff")}</label>
            <label className="flex items-center gap-2"><input type="checkbox" name="disabled" defaultChecked={e.disabled} /> {t("people.disabled")}</label>
          </div>
        </Card>
        <Card title={t("people.section_pay")}>
          <Grid cols={4}>
            <Field label={t("people.payout")}><select name="payout" defaultValue={e.payout_method}>{["bank", "wallet", "cash"].map((p) => <option key={p} value={p}>{t(`people.payout.${p}` as Key)}</option>)}</select></Field>
            <Field label={t("people.bank_name")}><input name="bank_name" defaultValue={e.bank_name} /></Field>
            <Field label={t("people.bank_account")}><input name="bank_account" defaultValue={e.bank_account} /></Field>
            <Field label={t("people.wallet")}><input name="wallet" defaultValue={e.wallet_number} /></Field>
            <Field label={t("people.si_number")}><input name="si_number" defaultValue={e.si_number} /></Field>
          </Grid>
          <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" name="si" defaultChecked={e.si_enrolled} /> {t("people.si_enrolled")}</label>
        </Card>
        <Button>{t("common.save")}</Button>
      </form>
      <Card title={t("people.employment_status")}>
        <form action={setStatus} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="id" value={id} />
          <Field label={t("common.status")}><select name="to" defaultValue={e.status}>{["active", "suspended", "left"].map((s) => <option key={s} value={s}>{t(`people.status.${s}` as Key)}</option>)}</select></Field>
          <Field label={t("people.last_day")}><input type="date" name="day" defaultValue={d(e.termination_date)} /></Field>
          <Button kind="secondary">{t("common.save")}</Button>
        </form>
        <p className="mt-2 text-xs text-ink-2">{t("people.status_hint")}</p>
      </Card>
    </div>
  );
}
