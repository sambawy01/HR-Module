import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { randomBytes } from "node:crypto";
import { audit, requireUser } from "@/lib/auth/session";
import { ROLES, isRole } from "@/lib/auth/roles";
import { hashPassword } from "@/lib/auth/password";
import { q, ymd } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, Empty, Field, Flash, Grid, PageHead, Tabs } from "@/components/ui";
import { optStr, str } from "@/lib/format";
import { isDay, isTime } from "@/lib/time";
import { loadRules } from "@/lib/hr/store";
import { usaliConfigured } from "@/lib/payroll/run";

const DAYS = [0, 1, 2, 3, 4, 5, 6];
const go = (tab: string, k: "msg" | "err" = "msg", v = "1") => `/settings?tab=${tab}&${k}=${encodeURIComponent(v)}`;

async function run(tab: string, action: string, fn: () => Promise<unknown>) {
  const u = await requireUser("settings.manage");
  try { await fn(); } catch (e) { console.error(action, e); redirect(go(tab, "err", "save")); }
  await audit(u.id, action, "settings", tab);
  redirect(go(tab));
}

async function saveSite(fd: FormData) {
  "use server";
  const id = Number(fd.get("id")) || null;
  const lat = optStr(fd, "lat"), lng = optStr(fd, "lng");
  const rest = DAYS.filter((d) => fd.get(`rest${d}`) === "on");
  const vals = [str(fd, "code").toUpperCase(), str(fd, "name"), str(fd, "name_ar"), lat ? Number(lat) : null, lng ? Number(lng) : null, Number(fd.get("fence")) || 150,
    str(fd, "outside") === "reject" ? "reject" : "flag", fd.get("phone") === "on", fd.get("selfie") === "on", ["off", "flag", "reject"].includes(str(fd, "face")) ? str(fd, "face") : "flag",
    rest, optStr(fd, "usali"), fd.get("active") === "on"];
  await run("sites", id ? "site.update" : "site.create", () => id
    ? q(`UPDATE sites SET code=$2, name=$3, name_ar=$4, latitude=$5, longitude=$6, geofence_m=$7, outside_fence=$8, allow_phone=$9, require_selfie=$10, face_check=$11,
           weekly_rest_days=$12, usali_cost_centre=$13, active=$14 WHERE id=$1`, [id, ...vals])
    : q(`INSERT INTO sites (code, name, name_ar, latitude, longitude, geofence_m, outside_fence, allow_phone, require_selfie, face_check, weekly_rest_days, usali_cost_centre, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, vals));
}

async function saveDept(fd: FormData) {
  "use server";
  const id = Number(fd.get("id")) || null;
  const vals = [str(fd, "code").toUpperCase(), str(fd, "name"), str(fd, "name_ar"), Number(fd.get("parent")) || null, optStr(fd, "exp"), optStr(fd, "er"), fd.get("active") === "on"];
  await run("org", "department.save", () => id
    ? q("UPDATE departments SET code=$2, name=$3, name_ar=$4, parent_id=$5, usali_expense_account=$6, usali_employer_cost_account=$7, active=$8 WHERE id=$1", [id, ...vals])
    : q("INSERT INTO departments (code, name, name_ar, parent_id, usali_expense_account, usali_employer_cost_account, active) VALUES ($1,$2,$3,$4,$5,$6,$7)", vals));
}

async function saveJob(fd: FormData) {
  "use server";
  const id = Number(fd.get("id")) || null;
  const vals = [str(fd, "code").toUpperCase(), str(fd, "title"), str(fd, "title_ar"), Number(fd.get("dept")) || null, Number(fd.get("budget")) || 0, fd.get("active") === "on"];
  await run("org", "job.save", () => id
    ? q("UPDATE jobs SET code=$2, title=$3, title_ar=$4, department_id=$5, budget_headcount=$6, active=$7 WHERE id=$1", [id, ...vals])
    : q("INSERT INTO jobs (code, title, title_ar, department_id, budget_headcount, active) VALUES ($1,$2,$3,$4,$5,$6)", vals));
}

async function saveTemplate(fd: FormData) {
  "use server";
  const s = str(fd, "starts"), e = str(fd, "ends");
  if (!isTime(s) || !isTime(e)) redirect(go("shifts", "err", "save"));
  await run("shifts", "shift_template.save", () => q(
    `INSERT INTO shift_templates (code, name, starts_at, ends_at, break_minutes) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at, break_minutes = EXCLUDED.break_minutes, active = true`,
    [str(fd, "code").toUpperCase(), str(fd, "name"), s, e, Number(fd.get("break")) || 0]));
}

async function saveHoliday(fd: FormData) {
  "use server";
  const day = str(fd, "day");
  if (fd.get("op") === "delete") return run("holidays", "holiday.delete", () => q("DELETE FROM public_holidays WHERE day = $1", [day]));
  if (!isDay(day)) redirect(go("holidays", "err", "save"));
  await run("holidays", "holiday.save", () => q(
    "INSERT INTO public_holidays (day, name, name_ar) VALUES ($1,$2,$3) ON CONFLICT (day) DO UPDATE SET name = EXCLUDED.name, name_ar = EXCLUDED.name_ar",
    [day, str(fd, "name"), str(fd, "name_ar")]));
}

async function saveDevice(fd: FormData) {
  "use server";
  if (fd.get("op") === "toggle") return run("devices", "device.toggle", () => q("UPDATE devices SET active = NOT active WHERE id = $1", [Number(fd.get("id"))]));
  await run("devices", "device.add", () => q("INSERT INTO devices (serial, site_id, name) VALUES ($1,$2,$3)", [str(fd, "serial"), Number(fd.get("site")), str(fd, "name")]));
}

async function saveUser(fd: FormData) {
  "use server";
  const u = await requireUser("settings.manage");
  const op = str(fd, "op");
  const id = Number(fd.get("id"));
  if (op === "toggle") {
    if (id === u.id) redirect(go("users", "err", "self"));
    return run("users", "user.toggle", () => q("UPDATE users SET active = NOT active, session_version = session_version + 1 WHERE id = $1", [id]));
  }
  if (op === "role") {
    const role = str(fd, "role");
    if (!isRole(role) || id === u.id) redirect(go("users", "err", id === u.id ? "self" : "save"));
    return run("users", "user.role", () => q("UPDATE users SET role = $2, session_version = session_version + 1 WHERE id = $1 AND (employee_id IS NOT NULL OR $2 <> 'employee')", [id, role]));
  }
  const temp = `Hr-${randomBytes(4).toString("hex")}!`;
  const role = str(fd, "role");
  const showOnce = async () => (await cookies()).set("hr_temp_pw", temp, { httpOnly: true, sameSite: "strict", path: "/settings", maxAge: 300, secure: process.env.COOKIE_SECURE !== "0" && process.env.NODE_ENV === "production" });
  if (op === "reset") {
    await showOnce();
    await run("users", "user.reset", async () => q("UPDATE users SET password_hash = $2, session_version = session_version + 1, failed_logins = 0, locked_until = NULL WHERE id = $1", [id, await hashPassword(temp)]));
  }
  if (op === "create") {
    if (!isRole(role) || role === "employee") redirect(go("users", "err", "save"));
    await showOnce();
    await run("users", "user.create", async () => q("INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,$4)", [str(fd, "email").toLowerCase(), str(fd, "name"), await hashPassword(temp), role]));
  }
}

const RULE_FIELDS: { col: string; key: string; type: "int" | "num" | "time" }[] = [
  { col: "probation_max_months", key: "probationMaxMonths", type: "int" }, { col: "max_hours_day", key: "maxHoursDay", type: "int" },
  { col: "max_hours_week", key: "maxHoursWeek", type: "int" }, { col: "annual_leave_yr1", key: "annualLeaveYr1", type: "int" },
  { col: "annual_leave_yr2", key: "annualLeaveYr2", type: "int" }, { col: "annual_leave_senior", key: "annualLeaveSenior", type: "int" },
  { col: "annual_leave_senior_yrs", key: "annualLeaveSeniorYrs", type: "int" }, { col: "annual_leave_senior_age", key: "annualLeaveSeniorAge", type: "int" },
  { col: "annual_leave_disabled", key: "annualLeaveDisabled", type: "int" }, { col: "carry_over_max_days", key: "carryOverMaxDays", type: "int" },
  { col: "grace_minutes", key: "graceMinutes", type: "int" }, { col: "overtime_min_minutes", key: "overtimeMinMinutes", type: "int" },
  { col: "night_starts", key: "nightStarts", type: "time" }, { col: "night_ends", key: "nightEnds", type: "time" },
  { col: "penalty_cap_days", key: "penaltyCapDays", type: "int" }, { col: "absence_consec_warn_days", key: "absenceConsecWarnDays", type: "int" },
  { col: "absence_year_warn_days", key: "absenceYearWarnDays", type: "int" }, { col: "face_match_threshold", key: "faceMatchThreshold", type: "num" },
  { col: "max_gps_accuracy_m", key: "maxGpsAccuracyM", type: "int" }, { col: "biometric_retention_days", key: "biometricRetentionDays", type: "int" },
];

/** A law change is a new dated row, never an edit of the old one, so past months recompute the same. */
async function saveRules(fd: FormData) {
  "use server";
  const u = await requireUser("settings.manage");
  const from = str(fd, "from");
  if (!isDay(from)) redirect(go("rules", "err", "save"));
  const vals = RULE_FIELDS.map((f) => (f.type === "time" ? str(fd, f.col) : Number(fd.get(f.col))));
  const cols = RULE_FIELDS.map((f) => f.col);
  await run("rules", "rules.save", () => q(
    `INSERT INTO hr_rules (effective_from, ${cols.join(", ")}, note, updated_by) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")}, $${cols.length + 2}, $${cols.length + 3})
     ON CONFLICT (effective_from) DO UPDATE SET ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(", ")}, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [from, ...vals, str(fd, "note"), u.id]));
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireUser("settings.manage");
  const { t, locale } = await getT();
  const sp = await searchParams;
  const tab = sp.tab ?? "sites";
  const tabs = ["sites", "org", "shifts", "holidays", "devices", "users", "rules"].map((k) => ({ key: k, href: `/settings?tab=${k}`, label: t(`set.tab.${k}` as Key) }));
  const head = (<><PageHead title={t("nav.settings")} /><Tabs items={tabs} active={tab} />
    <Flash msg={sp.msg ? t("common.saved") : undefined} err={sp.err ? t(sp.err === "self" ? "set.err_self" : "common.error") : undefined} /></>);
  const check = (name: string, on: boolean, label: string) => <label className="flex items-center gap-1 text-sm"><input type="checkbox" name={name} defaultChecked={on} /> {label}</label>;
  const dayName = (d: number) => t(`day.${d}` as Key);

  if (tab === "sites") {
    const sites = await q<{ id: string; code: string; name: string; name_ar: string; latitude: number | null; longitude: number | null; geofence_m: number; outside_fence: string; allow_phone: boolean; require_selfie: boolean; face_check: string; weekly_rest_days: number[]; usali_cost_centre: string | null; active: boolean }>("SELECT * FROM sites ORDER BY code");
    const form = (s?: (typeof sites)[number]) => (
      <form action={saveSite} className="space-y-3" key={s?.id ?? "new"}>
        {s && <input type="hidden" name="id" value={s.id} />}
        <Grid cols={4}>
          <Field label={t("common.code")}><input name="code" required defaultValue={s?.code} pattern="[A-Za-z0-9][A-Za-z0-9-]{1,19}" /></Field>
          <Field label={t("common.name")}><input name="name" required defaultValue={s?.name} /></Field>
          <Field label={t("common.name_ar")}><input name="name_ar" dir="rtl" defaultValue={s?.name_ar} /></Field>
          <Field label={t("set.usali_cc")}><input name="usali" defaultValue={s?.usali_cost_centre ?? ""} /></Field>
          <Field label={t("set.lat")}><input name="lat" type="number" step="any" defaultValue={s?.latitude ?? ""} /></Field>
          <Field label={t("set.lng")}><input name="lng" type="number" step="any" defaultValue={s?.longitude ?? ""} /></Field>
          <Field label={t("set.fence")}><input name="fence" type="number" min={20} max={5000} defaultValue={s?.geofence_m ?? 150} /></Field>
          <Field label={t("set.outside")}><select name="outside" defaultValue={s?.outside_fence ?? "flag"}><option value="flag">{t("set.flag")}</option><option value="reject">{t("set.reject")}</option></select></Field>
          <Field label={t("set.face_check")}><select name="face" defaultValue={s?.face_check ?? "flag"}><option value="off">{t("set.off")}</option><option value="flag">{t("set.flag")}</option><option value="reject">{t("set.reject")}</option></select></Field>
        </Grid>
        <div className="flex flex-wrap gap-4">{check("phone", s?.allow_phone ?? true, t("set.allow_phone"))}{check("selfie", s?.require_selfie ?? true, t("set.require_selfie"))}{check("active", s?.active ?? true, t("set.active"))}</div>
        <div className="flex flex-wrap items-center gap-3 text-sm"><span className="text-ink-2">{t("set.rest_days")}:</span>{DAYS.map((d) => check(`rest${d}`, (s?.weekly_rest_days ?? [5]).includes(d), dayName(d)))}</div>
        <Button>{t("common.save")}</Button>
      </form>);
    return (<div>{head}
      <p className="mb-4 text-sm text-ink-2">{t("set.sites_hint")}</p>
      {sites.map((s) => <Card key={s.id} title={`${s.code} · ${pick(locale, s.name, s.name_ar)}`} actions={s.latitude !== null ? <a className="text-xs text-accent" target="_blank" rel="noopener noreferrer" href={`https://www.openstreetmap.org/?mlat=${s.latitude}&mlon=${s.longitude}#map=17/${s.latitude}/${s.longitude}`}>{t("set.map")} ↗</a> : <Badge tone="warn">{t("set.no_location")}</Badge>}>{form(s)}</Card>)}
      <Card title={t("set.new_site")}>{form()}</Card>
    </div>);
  }

  if (tab === "org") {
    const depts = await q<{ id: string; code: string; name: string; name_ar: string; parent_id: string | null; usali_expense_account: string | null; usali_employer_cost_account: string | null; active: boolean }>("SELECT * FROM departments ORDER BY code");
    const jobs = await q<{ id: string; code: string; title: string; title_ar: string; department_id: string | null; budget_headcount: number; active: boolean; n: string }>(
      "SELECT j.*, (SELECT count(*) FROM employees e WHERE e.job_id = j.id AND e.status = 'active')::text AS n FROM jobs j ORDER BY j.code");
    const deptSel = (name: string, v?: string | null) => <select name={name} defaultValue={v ?? ""}><option value="">—</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.code} · {pick(locale, d.name, d.name_ar)}</option>)}</select>;
    return (<div>{head}
      <Card title={t("set.departments")}>
        <table><thead><tr><th>{t("common.code")}</th><th>{t("common.name")}</th><th>{t("common.name_ar")}</th><th>{t("set.parent")}</th><th>{t("set.usali_accounts")}</th><th /><th /></tr></thead>
          <tbody>{[...depts, undefined].map((d) => (
            <tr key={d?.id ?? "new"}><td colSpan={7}><form action={saveDept} className="flex flex-wrap items-center gap-2">
              {d && <input type="hidden" name="id" value={d.id} />}
              <input name="code" required defaultValue={d?.code} className="w-24" placeholder={t("common.code")} /><input name="name" required defaultValue={d?.name} placeholder={t("common.name")} />
              <input name="name_ar" dir="rtl" defaultValue={d?.name_ar} placeholder={t("common.name_ar")} />{deptSel("parent", d?.parent_id)}
              <input name="exp" defaultValue={d?.usali_expense_account ?? ""} className="w-24" placeholder={t("set.wages_acct")} /><input name="er" defaultValue={d?.usali_employer_cost_account ?? ""} className="w-24" placeholder={t("set.er_acct")} />
              {check("active", d?.active ?? true, t("set.active"))}<Button kind={d ? "secondary" : "primary"}>{d ? t("common.save") : t("common.add")}</Button></form></td></tr>))}</tbody></table>
      </Card>
      <Card title={t("set.jobs")}>
        <table><tbody>{[...jobs, undefined].map((j) => (
          <tr key={j?.id ?? "new"}><td><form action={saveJob} className="flex flex-wrap items-center gap-2">
            {j && <input type="hidden" name="id" value={j.id} />}
            <input name="code" required defaultValue={j?.code} className="w-24" placeholder={t("common.code")} /><input name="title" required defaultValue={j?.title} placeholder={t("common.title")} />
            <input name="title_ar" dir="rtl" defaultValue={j?.title_ar} placeholder={t("common.title_ar")} />{deptSel("dept", j?.department_id)}
            <label className="flex items-center gap-1 text-xs">{t("set.budget")}<input name="budget" type="number" min={0} defaultValue={j?.budget_headcount ?? 0} className="w-16" /></label>
            {j && <span className="text-xs text-ink-2">{t("set.filled", { n: j.n })}</span>}
            {check("active", j?.active ?? true, t("set.active"))}<Button kind={j ? "secondary" : "primary"}>{j ? t("common.save") : t("common.add")}</Button></form></td></tr>))}</tbody></table>
      </Card>
    </div>);
  }

  if (tab === "shifts") {
    const tpl = await q<{ code: string; name: string; starts_at: string; ends_at: string; break_minutes: number }>("SELECT * FROM shift_templates WHERE active ORDER BY starts_at");
    return (<div>{head}<Card title={t("set.templates")}>
      <table><tbody>{[...tpl, undefined].map((s) => (
        <tr key={s?.code ?? "new"}><td><form action={saveTemplate} className="flex flex-wrap items-center gap-2">
          <input name="code" required defaultValue={s?.code} readOnly={!!s} className="w-20" placeholder={t("common.code")} /><input name="name" required defaultValue={s?.name} placeholder={t("common.name")} />
          <input name="starts" type="time" required defaultValue={s?.starts_at.slice(0, 5)} /><span>–</span><input name="ends" type="time" required defaultValue={s?.ends_at.slice(0, 5)} />
          <label className="flex items-center gap-1 text-xs">{t("set.break")}<input name="break" type="number" min={0} max={240} defaultValue={s?.break_minutes ?? 60} className="w-16" /></label>
          <Button kind={s ? "secondary" : "primary"}>{s ? t("common.save") : t("common.add")}</Button></form></td></tr>))}</tbody></table>
      <p className="mt-2 text-xs text-ink-2">{t("set.templates_hint")}</p>
    </Card></div>);
  }

  if (tab === "holidays") {
    const hol = await q<{ day: Date; name: string; name_ar: string }>("SELECT * FROM public_holidays WHERE day >= date_trunc('year', now()) - interval '1 year' ORDER BY day");
    return (<div>{head}<Card title={t("set.holidays")}>
      {hol.length === 0 ? <Empty>{t("common.empty")}</Empty> : <table><tbody>{hol.map((h) => (
        <tr key={ymd(h.day)}><td className="num">{ymd(h.day)}</td><td>{dayName(new Date(ymd(h.day) + "T12:00:00Z").getUTCDay())}</td><td>{pick(locale, h.name, h.name_ar)}</td>
          <td><form action={saveHoliday}><input type="hidden" name="day" value={ymd(h.day)} /><Button kind="secondary" name="op" value="delete">✕</Button></form></td></tr>))}</tbody></table>}
      <form action={saveHoliday} className="mt-4 flex flex-wrap items-end gap-2 border-t border-wash pt-4">
        <Field label={t("common.date")}><input type="date" name="day" required /></Field><Field label={t("common.name")}><input name="name" required /></Field>
        <Field label={t("common.name_ar")}><input name="name_ar" dir="rtl" /></Field><Button>{t("common.add")}</Button></form>
      <p className="mt-2 text-xs text-ink-2">{t("set.holidays_hint")}</p>
    </Card></div>);
  }

  if (tab === "devices") {
    const devs = await q<{ id: string; serial: string; name: string; site: string; last_seen_at: Date | null; last_ip: string | null; active: boolean }>("SELECT d.*, s.code AS site FROM devices d JOIN sites s ON s.id = d.site_id ORDER BY d.serial");
    const sites = await q<{ id: string; code: string }>("SELECT id, code FROM sites WHERE active ORDER BY code");
    const base = process.env.APP_URL ?? "https://hr.example.com";
    return (<div>{head}<Card title={t("set.devices")}>
      {devs.length === 0 ? <Empty>{t("common.empty")}</Empty> : <table><thead><tr><th>{t("set.serial")}</th><th>{t("common.name")}</th><th>{t("common.site")}</th><th>{t("set.last_seen")}</th><th /></tr></thead>
        <tbody>{devs.map((d) => {
          const fresh = d.last_seen_at && Date.now() - new Date(d.last_seen_at).getTime() < 15 * 60_000;
          return (<tr key={d.id}><td className="num">{d.serial}</td><td>{d.name}</td><td>{d.site}</td>
            <td>{d.last_seen_at ? <Badge tone={fresh ? "good" : "warn"}>{new Date(d.last_seen_at).toLocaleString("en-GB", { timeZone: "Africa/Cairo" })}</Badge> : <Badge>{t("set.never")}</Badge>} <span className="text-xs text-ink-2">{d.last_ip}</span></td>
            <td><form action={saveDevice}><input type="hidden" name="id" value={d.id} /><Button kind="secondary" name="op" value="toggle">{d.active ? t("set.disable") : t("set.enable")}</Button></form></td></tr>);
        })}</tbody></table>}
      <form action={saveDevice} className="mt-4 flex flex-wrap items-end gap-2 border-t border-wash pt-4">
        <Field label={t("set.serial")}><input name="serial" required pattern="[A-Za-z0-9_-]{4,40}" /></Field><Field label={t("common.name")}><input name="name" /></Field>
        <Field label={t("common.site")}><select name="site">{sites.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}</select></Field><Button>{t("common.add")}</Button></form>
      <div className="mt-4 rounded-md bg-wash p-3 text-xs"><p className="font-medium">{t("set.device_setup")}</p><p className="mt-1">{t("set.device_setup_text")}</p><p className="num mt-1 select-all">{base}/iclock/cdata</p></div>
    </Card></div>);
  }

  if (tab === "users") {
    const users = await q<{ id: string; email: string; name: string; role: string; active: boolean; employee_id: string | null; last_login_at: Date | null }>("SELECT id, email, name, role, active, employee_id, last_login_at FROM users ORDER BY role, name");
    const temp = (await cookies()).get("hr_temp_pw")?.value;
    return (<div>{head}
      {temp && <div className="mb-4 rounded-md border border-warn bg-warn-wash p-4 text-sm"><p className="font-medium">{t("people.temp_pw")}</p><p className="num mt-1 text-lg select-all">{temp}</p></div>}
      <Card title={t("set.users")}>
        <table><thead><tr><th>{t("common.name")}</th><th>{t("common.email")}</th><th>{t("set.role")}</th><th>{t("people.last_login")}</th><th /></tr></thead>
          <tbody>{users.map((x) => (
            <tr key={x.id} className={x.active ? "" : "opacity-50"}><td>{x.name}</td><td className="text-xs">{x.email}</td>
              <td><form action={saveUser} className="flex gap-1"><input type="hidden" name="id" value={x.id} /><input type="hidden" name="op" value="role" />
                <select name="role" defaultValue={x.role}>{ROLES.filter((r) => r !== "employee" || x.employee_id).map((r) => <option key={r} value={r}>{t(`role.${r}` as Key)}</option>)}</select><Button kind="secondary">✓</Button></form></td>
              <td className="num text-xs">{x.last_login_at ? ymd(x.last_login_at) : "–"}</td>
              <td><form action={saveUser} className="flex gap-1"><input type="hidden" name="id" value={x.id} />
                <Button kind="secondary" name="op" value="reset">{t("people.reset_pw")}</Button><Button kind="secondary" name="op" value="toggle">{x.active ? t("set.disable") : t("set.enable")}</Button></form></td></tr>))}</tbody></table>
        <p className="mt-2 text-xs text-ink-2">{t("set.users_hint")}</p>
      </Card>
      <Card title={t("set.new_user")}>
        <form action={saveUser} className="flex flex-wrap items-end gap-2"><input type="hidden" name="op" value="create" />
          <Field label={t("common.name")}><input name="name" required /></Field><Field label={t("common.email")}><input name="email" type="email" required /></Field>
          <Field label={t("set.role")}><select name="role">{ROLES.filter((r) => r !== "employee").map((r) => <option key={r} value={r}>{t(`role.${r}` as Key)}</option>)}</select></Field>
          <Button>{t("common.add")}</Button></form>
      </Card>
    </div>);
  }

  const rules = await loadRules();
  const latest = rules.reduce((a, b) => (a.effectiveFrom > b.effectiveFrom ? a : b));
  return (<div>{head}
    <Card title={t("set.rules")}>
      <p className="mb-3 text-sm text-ink-2">{t("set.rules_hint")}</p>
      <table><thead><tr><th>{t("set.rule")}</th>{rules.map((r) => <th key={r.effectiveFrom} className="num">{r.effectiveFrom}</th>)}</tr></thead>
        <tbody>{RULE_FIELDS.map((f) => <tr key={f.col}><td>{t(`rule.${f.col}` as Key)}</td>{rules.map((r) => <td key={r.effectiveFrom} className="num">{String(r[f.key as keyof typeof r])}</td>)}</tr>)}</tbody></table>
    </Card>
    <Card title={t("set.new_rules")}>
      <form action={saveRules} className="space-y-3">
        <Grid cols={4}>
          <Field label={t("set.effective_from")}><input type="date" name="from" required /></Field>
          {RULE_FIELDS.map((f) => <Field key={f.col} label={t(`rule.${f.col}` as Key)}><input name={f.col} required type={f.type === "time" ? "time" : "number"} step={f.type === "num" ? "0.01" : "1"} defaultValue={String(latest[f.key as keyof typeof latest])} /></Field>)}
        </Grid>
        <Field label={t("common.note")}><input name="note" placeholder={t("set.rules_note")} /></Field>
        <Button>{t("common.save")}</Button>
      </form>
    </Card>
    <Card title="USALI-12"><p className="text-sm">{usaliConfigured() ? <Badge tone="good">{t("set.usali_on")}</Badge> : <Badge>{t("set.usali_off")}</Badge>}</p><p className="mt-2 text-xs text-ink-2">{t("set.usali_hint")}</p></Card>
  </div>);
}
