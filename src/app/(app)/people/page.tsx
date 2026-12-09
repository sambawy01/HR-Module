import Link from "next/link";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { randomBytes } from "node:crypto";
import { audit, requireUser, visibleEmployees } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { hashPassword } from "@/lib/auth/password";
import { q, tx, ymd } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, Empty, Field, Flash, Grid, PageHead, Stat, Stats } from "@/components/ui";
import { optStr, str } from "@/lib/format";
import { isDay, addDays, addMonths } from "@/lib/time";
import { parseAmountToMinor } from "@/lib/payroll/money";
import { CONTRACT_KINDS, contractProblems, type ContractKind } from "@/lib/hr/contracts";
import { rulesOn } from "@/lib/hr/store";

async function createEmployee(fd: FormData) {
  "use server";
  const u = await requireUser("people.edit");
  const code = str(fd, "code").toUpperCase();
  const hire = str(fd, "hire");
  const kind = str(fd, "kind") as ContractKind;
  let pay: bigint;
  try { pay = parseAmountToMinor(str(fd, "pay")); } catch { redirect("/people?new=1&err=pay"); }
  if (!/^[A-Z0-9][A-Z0-9-]{0,19}$/.test(code) || !isDay(hire) || !CONTRACT_KINDS.includes(kind) || !str(fd, "name")) redirect("/people?new=1&err=1");
  const rules = await rulesOn(hire);
  const probation = fd.get("probation") === "on" ? addDays(addMonths(hire, rules.probationMaxMonths), -1) : null;
  const ends = optStr(fd, "ends");
  const problems = contractProblems(rules, { kind, startsOn: hire, endsOn: ends, probationEndsOn: probation, fixedTermReason: str(fd, "reason"), weeklyHours: 48, jobId: Number(fd.get("job")) || null }, []);
  if (problems.length) redirect(`/people?new=1&err=${problems[0]}`);
  const email = optStr(fd, "email")?.toLowerCase() ?? null;
  const temp = fd.get("login") === "on" && email ? `Hr-${randomBytes(4).toString("hex")}!` : null;
  let id: number;
  try {
    id = await tx(async (c) => {
      const e = await c.query<{ id: string }>(
        `INSERT INTO employees (code, name, name_ar, email, phone, national_id, hire_date, site_id, department_id, job_id, manager_id, device_pin, gender, birth_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [code, str(fd, "name"), str(fd, "name_ar"), email, optStr(fd, "phone"), optStr(fd, "national_id"), hire, Number(fd.get("site")),
          Number(fd.get("dept")) || null, Number(fd.get("job")) || null, Number(fd.get("manager")) || null, Number(fd.get("pin")) || null,
          optStr(fd, "gender"), isDay(str(fd, "birth")) ? str(fd, "birth") : null]);
      const eid = Number(e.rows[0].id);
      await c.query(`INSERT INTO contracts (employee_id, kind, starts_on, ends_on, probation_ends_on, fixed_term_reason, pay_type, base_pay_minor, job_id, created_by)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [eid, kind, hire, ends, probation, str(fd, "reason"), ["monthly", "daily", "hourly"].includes(str(fd, "pay_type")) ? str(fd, "pay_type") : "monthly", pay!.toString(), Number(fd.get("job")) || null, u.id]);
      if (temp) await c.query("INSERT INTO users (email, name, password_hash, role, employee_id) VALUES ($1,$2,$3,'employee',$4)", [email, str(fd, "name"), await hashPassword(temp), eid]);
      return eid;
    });
  } catch { redirect("/people?new=1&err=duplicate"); }
  await audit(u.id, "employee.create", "employee", id!, { code });
  // The first password is shown once on the profile page, from a short-lived cookie, never in the URL.
  if (temp) (await cookies()).set("hr_temp_pw", `${id!}:${temp}`, { httpOnly: true, sameSite: "strict", path: "/people", maxAge: 300, secure: process.env.COOKIE_SECURE !== "0" && process.env.NODE_ENV === "production" });
  redirect(`/people/${id!}?msg=created`);
}

export default async function PeoplePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requireUser();
  if (!can(u.role, "team.view") && !can(u.role, "people.view_all")) redirect(u.employeeId ? `/people/${u.employeeId}` : "/");
  const { t, locale } = await getT();
  const sp = await searchParams;
  const scope = await visibleEmployees(u);
  const edit = can(u.role, "people.edit");
  const status = sp.status ?? "active";
  const term = (sp.q ?? "").trim();
  const rows = await q<{ id: string; code: string; name: string; name_ar: string; email: string | null; phone: string | null; status: string; hire_date: Date; dept: string | null; dept_ar: string | null; job: string | null; job_ar: string | null; site: string; face: boolean; docs_missing: string }>(
    `SELECT e.id, e.code, e.name, e.name_ar, e.email, e.phone, e.status, e.hire_date, d.name AS dept, d.name_ar AS dept_ar, j.title AS job, j.title_ar AS job_ar, s.code AS site,
            EXISTS (SELECT 1 FROM face_profiles f WHERE f.employee_id = e.id) AS face,
            (SELECT count(*) FROM document_types t WHERE t.required AND (t.code <> 'military_status' OR e.gender IS DISTINCT FROM 'female') AND NOT EXISTS (SELECT 1 FROM employee_documents x WHERE x.employee_id = e.id AND x.doc_type = t.code))::text AS docs_missing
       FROM employees e JOIN sites s ON s.id = e.site_id LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN jobs j ON j.id = e.job_id
      WHERE ($1::bigint[] IS NULL OR e.id = ANY($1)) AND ($2 = 'all' OR e.status = $2)
        AND ($3 = '' OR e.name ILIKE '%' || $3 || '%' OR e.name_ar ILIKE '%' || $3 || '%' OR e.code ILIKE '%' || $3 || '%')
        AND ($4::bigint IS NULL OR e.department_id = $4)
      ORDER BY e.name`, [scope, status, term, sp.dept ? Number(sp.dept) : null]);
  const [sites, depts, jobs, managers] = await Promise.all([
    q<{ id: string; code: string; name: string }>("SELECT id, code, name FROM sites WHERE active ORDER BY code"),
    q<{ id: string; name: string; name_ar: string }>("SELECT id, name, name_ar FROM departments WHERE active ORDER BY name"),
    q<{ id: string; title: string; title_ar: string }>("SELECT id, title, title_ar FROM jobs WHERE active ORDER BY title"),
    q<{ id: string; name: string; name_ar: string }>("SELECT id, name, name_ar FROM employees WHERE status = 'active' ORDER BY name"),
  ]);
  const missingDocs = rows.filter((r) => Number(r.docs_missing) > 0).length;
  const errMsg = sp.err ? (sp.err === "duplicate" ? t("people.err_duplicate") : sp.err === "pay" ? t("people.err_pay") : t(`contract.err.${sp.err}` as Key)) : undefined;

  return (
    <div>
      <PageHead title={t("nav.people")} sub={t("people.sub")} actions={edit && !sp.new ? <Link href="/people?new=1#new" className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink">+ {t("people.new")}</Link> : undefined} />
      <Flash err={errMsg} />
      <Stats>
        <Stat label={t("people.headcount")} value={rows.filter((r) => r.status === "active").length} />
        <Stat label={t("people.no_face")} value={rows.filter((r) => r.status === "active" && !r.face).length} />
        {edit && <Stat label={t("people.docs_missing")} value={missingDocs} tone={missingDocs ? "warn" : "good"} />}
      </Stats>
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <Field label={t("common.search")}><input name="q" defaultValue={term} /></Field>
        <Field label={t("common.department")}><select name="dept" defaultValue={sp.dept ?? ""}><option value="">{t("common.all")}</option>{depts.map((d) => <option key={d.id} value={d.id}>{pick(locale, d.name, d.name_ar)}</option>)}</select></Field>
        <Field label={t("common.status")}><select name="status" defaultValue={status}>{["active", "suspended", "left", "all"].map((s) => <option key={s} value={s}>{t(`people.status.${s}` as Key)}</option>)}</select></Field>
        <Button kind="secondary">{t("common.filter")}</Button>
      </form>
      <Card>
        {rows.length === 0 ? <Empty>{t("common.empty")}</Empty> : (
          <div className="overflow-x-auto"><table>
            <thead><tr><th>{t("common.code")}</th><th>{t("common.name")}</th><th>{t("people.job")}</th><th>{t("common.department")}</th><th>{t("common.site")}</th><th>{t("people.hired")}</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}><td className="text-xs text-ink-2">{r.code}</td>
                <td><Link className="font-medium text-accent" href={`/people/${r.id}`}>{pick(locale, r.name, r.name_ar)}</Link><div className="text-xs text-ink-2">{r.email ?? r.phone ?? ""}</div></td>
                <td>{r.job ? pick(locale, r.job, r.job_ar) : "–"}</td><td>{r.dept ? pick(locale, r.dept, r.dept_ar) : "–"}</td><td className="text-xs">{r.site}</td>
                <td className="num text-xs">{ymd(r.hire_date)}</td>
                <td className="flex flex-wrap gap-1">{r.status !== "active" && <Badge tone="bad">{t(`people.status.${r.status}` as Key)}</Badge>}
                  {!r.face && r.status === "active" && <Badge>{t("people.no_face_short")}</Badge>}
                  {edit && Number(r.docs_missing) > 0 && <Badge tone="warn">{t("people.docs_short", { n: r.docs_missing })}</Badge>}</td></tr>))}</tbody>
          </table></div>)}
      </Card>
      {edit && sp.new && (
        <Card title={t("people.new")}>
          <form id="new" action={createEmployee} className="space-y-4">
            <h3 className="text-sm font-semibold">{t("people.section_person")}</h3>
            <Grid cols={4}>
              <Field label={t("common.code")}><input name="code" required pattern="[A-Za-z0-9][A-Za-z0-9-]{0,19}" /></Field>
              <Field label={t("common.name")}><input name="name" required /></Field>
              <Field label={t("common.name_ar")}><input name="name_ar" dir="rtl" /></Field>
              <Field label={t("people.national_id")}><input name="national_id" inputMode="numeric" pattern="[0-9]{14}|[A-Za-z0-9]{5,20}" /></Field>
              <Field label={t("common.email")}><input name="email" type="email" /></Field>
              <Field label={t("common.phone")}><input name="phone" type="tel" /></Field>
              <Field label={t("people.birth")}><input name="birth" type="date" /></Field>
              <Field label={t("people.gender")}><select name="gender"><option value="">—</option><option value="male">{t("people.male")}</option><option value="female">{t("people.female")}</option></select></Field>
            </Grid>
            <h3 className="text-sm font-semibold">{t("people.section_job")}</h3>
            <Grid cols={4}>
              <Field label={t("people.hired")}><input name="hire" type="date" required /></Field>
              <Field label={t("common.site")}><select name="site" required>{sites.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}</select></Field>
              <Field label={t("common.department")}><select name="dept"><option value="">—</option>{depts.map((d) => <option key={d.id} value={d.id}>{pick(locale, d.name, d.name_ar)}</option>)}</select></Field>
              <Field label={t("people.job")}><select name="job"><option value="">—</option>{jobs.map((j) => <option key={j.id} value={j.id}>{pick(locale, j.title, j.title_ar)}</option>)}</select></Field>
              <Field label={t("common.manager")}><select name="manager"><option value="">—</option>{managers.map((m) => <option key={m.id} value={m.id}>{pick(locale, m.name, m.name_ar)}</option>)}</select></Field>
              <Field label={t("people.device_pin")} hint={t("people.device_pin_hint")}><input name="pin" type="number" min={1} /></Field>
            </Grid>
            <h3 className="text-sm font-semibold">{t("people.section_contract")}</h3>
            <Grid cols={4}>
              <Field label={t("common.type")}><select name="kind">{CONTRACT_KINDS.map((k) => <option key={k} value={k}>{t(`contract.kind.${k}` as Key)}</option>)}</select></Field>
              <Field label={t("contract.ends")} hint={t("contract.ends_hint")}><input name="ends" type="date" /></Field>
              <Field label={t("contract.reason")}><input name="reason" /></Field>
              <Field label={t("contract.pay_type")}><select name="pay_type"><option value="monthly">{t("contract.monthly")}</option><option value="daily">{t("contract.daily")}</option><option value="hourly">{t("contract.hourly")}</option></select></Field>
              <Field label={t("contract.base_pay")}><input name="pay" required inputMode="decimal" placeholder="12000.00" /></Field>
            </Grid>
            <div className="flex flex-wrap gap-6 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" name="probation" defaultChecked /> {t("contract.with_probation")}</label>
              <label className="flex items-center gap-2"><input type="checkbox" name="login" defaultChecked /> {t("people.create_login")}</label>
            </div>
            <Button>{t("common.save")}</Button>
          </form>
        </Card>)}
    </div>
  );
}
