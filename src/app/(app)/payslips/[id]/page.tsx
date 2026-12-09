import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one } from "@/lib/db";
import { getT } from "@/lib/i18n";
import { money } from "@/lib/format";
import { PrintButton } from "@/components/print-button";

interface Item { code: string; category: "earning" | "deduction" | "employer"; labelEn: string; labelAr: string; amountMinor: string; quantityMilli: string | null }

/**
 * A bilingual payslip (English and Arabic side by side), laid out for A4. "Download"
 * is the browser's Save as PDF, which keeps Arabic shaping exactly as on screen.
 */
/** The payslip is bilingual on one page, so both words appear together. */
const PAYOUT: Record<string, string> = { bank: "Bank transfer / تحويل بنكي", wallet: "Mobile wallet / محفظة إلكترونية", cash: "Cash / نقداً" };

export default async function Payslip({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const { t } = await getT();
  const s = await one<{ employee_id: string; period: string; pay_type: string; gross_minor: string; deductions_minor: string; net_minor: string; items: Item[];
    published: boolean; code: string; name: string; name_ar: string; national_id: string | null; hire_date: Date; dept: string | null; dept_ar: string | null;
    job: string | null; job_ar: string | null; bank_name: string; bank_account: string; payout_method: string; si_number: string; rule_snapshot: { needsConfirmation: boolean }[] }>(
    `SELECT s.*, e.code, e.name, e.name_ar, e.national_id, e.hire_date, d.name AS dept, d.name_ar AS dept_ar, j.title AS job, j.title_ar AS job_ar,
            e.bank_name, e.bank_account, e.payout_method, e.si_number
       FROM payslips s JOIN employees e ON e.id = s.employee_id LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN jobs j ON j.id = e.job_id
      WHERE s.id = $1`, [id]);
  if (!s) notFound();
  const own = Number(s.employee_id) === u.employeeId;
  if (!(own && s.published) && !can(u.role, "payroll.view") && !can(u.role, "payroll.run")) redirect("/?denied=1");
  const company = process.env.NEXT_PUBLIC_COMPANY_NAME || "Company";
  const companyAr = process.env.COMPANY_NAME_AR || company;
  const earnings = s.items.filter((i) => i.category === "earning");
  const deductions = s.items.filter((i) => i.category === "deduction");
  const employer = s.items.filter((i) => i.category === "employer");
  const qty = (m: string | null) => (m === null ? "" : (Number(m) / 1000).toLocaleString("en-US", { maximumFractionDigits: 3 }));
  const masked = s.bank_account ? `•••• ${s.bank_account.slice(-4)}` : "";
  const unconfirmed = s.rule_snapshot.some((r) => r.needsConfirmation);
  const Row = ({ i }: { i: Item }) => (
    <tr><td>{i.labelEn}</td><td className="num text-center text-xs text-ink-2">{qty(i.quantityMilli)}</td><td className="num text-end">{money(i.amountMinor)}</td><td dir="rtl" className="text-end">{i.labelAr}</td></tr>
  );
  return (
    <div className="mx-auto max-w-3xl">
      <div className="no-print mb-4 flex justify-end gap-2"><PrintButton label={t("common.print")} /></div>
      <article className="rounded-lg border border-rule bg-white p-8 print:border-0 print:p-0" dir="ltr">
        <header className="mb-6 flex items-start justify-between border-b-2 border-ink pb-4">
          <div><div className="text-lg font-semibold">{company}</div><div className="text-sm text-ink-2">Payslip · {s.period}</div></div>
          <div dir="rtl" className="text-end"><div className="text-lg font-semibold">{companyAr}</div><div className="text-sm text-ink-2">قسيمة راتب · {s.period}</div></div>
        </header>
        <section className="mb-6 grid grid-cols-2 gap-x-8 gap-y-1 text-sm">
          <div><span className="text-ink-2">Employee: </span>{s.name} ({s.code})</div>
          <div dir="rtl" className="text-end"><span className="text-ink-2">الموظف: </span>{s.name_ar || s.name}</div>
          <div><span className="text-ink-2">Department / job: </span>{s.dept ?? "–"} / {s.job ?? "–"}</div>
          <div dir="rtl" className="text-end"><span className="text-ink-2">القسم / الوظيفة: </span>{s.dept_ar || s.dept || "–"} / {s.job_ar || s.job || "–"}</div>
          <div><span className="text-ink-2">Hire date: </span><span className="num">{s.hire_date.toISOString().slice(0, 10)}</span></div>
          <div className="text-end"><span className="text-ink-2">SI no. / رقم التأمين: </span><span className="num">{s.si_number || "–"}</span></div>
          <div><span className="text-ink-2">Paid by / طريقة الصرف: </span>{PAYOUT[s.payout_method] ?? s.payout_method}{s.payout_method === "bank" && <> · {s.bank_name} <span className="num">{masked}</span></>}</div>
        </section>
        <table className="mb-4 text-sm">
          <thead><tr><th>Earnings</th><th className="text-center">Qty</th><th className="text-end">EGP</th><th className="text-end" dir="rtl">الاستحقاقات</th></tr></thead>
          <tbody>{earnings.map((i, n) => <Row key={n} i={i} />)}
            <tr className="font-semibold"><td>Gross pay</td><td /><td className="num text-end">{money(s.gross_minor)}</td><td dir="rtl" className="text-end">إجمالي الاستحقاقات</td></tr></tbody>
        </table>
        <table className="mb-4 text-sm">
          <thead><tr><th>Deductions</th><th /><th className="text-end">EGP</th><th className="text-end" dir="rtl">الاستقطاعات</th></tr></thead>
          <tbody>{deductions.map((i, n) => <Row key={n} i={i} />)}
            <tr className="font-semibold"><td>Total deductions</td><td /><td className="num text-end">{money(s.deductions_minor)}</td><td dir="rtl" className="text-end">إجمالي الاستقطاعات</td></tr></tbody>
        </table>
        <div className="mb-6 flex items-center justify-between rounded bg-wash px-4 py-3 text-lg font-semibold">
          <span>Net pay</span><span className="num">EGP {money(s.net_minor)}</span><span dir="rtl">صافي الراتب</span>
        </div>
        {employer.length > 0 && (
          <table className="mb-4 text-xs text-ink-2">
            <thead><tr><th>Paid by the employer (not deducted)</th><th /><th className="text-end">EGP</th><th className="text-end" dir="rtl">يتحملها صاحب العمل</th></tr></thead>
            <tbody>{employer.map((i, n) => <Row key={n} i={i} />)}</tbody>
          </table>)}
        <footer className="mt-8 border-t border-rule pt-3 text-xs text-ink-2">
          Computer-generated payslip. · قسيمة صادرة إلكترونياً.
          {unconfirmed && <div className="mt-1">Statutory rates pending accountant confirmation. · النسب القانونية بانتظار اعتماد المحاسب.</div>}
        </footer>
      </article>
    </div>
  );
}
