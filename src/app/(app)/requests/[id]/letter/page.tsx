import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { one } from "@/lib/db";
import { getT } from "@/lib/i18n";
import { money } from "@/lib/format";
import { PrintButton } from "@/components/print-button";
import { today } from "@/lib/hr/store";

/** Salary certificate / employment letter / experience letter, filled from the record, in Arabic and English. */
export default async function Letter({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("requests.handle");
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const { t } = await getT();
  const r = await one<{ kind: string; name: string; name_ar: string; national_id: string | null; hire_date: Date; termination_date: Date | null; job: string | null; job_ar: string | null; base: string | null; allow: string | null }>(
    `SELECT r.kind, e.name, e.name_ar, e.national_id, e.hire_date, e.termination_date, j.title AS job, j.title_ar AS job_ar,
            c.base_pay_minor::text AS base, (SELECT sum(amount_minor)::text FROM contract_allowances a WHERE a.contract_id = c.id) AS allow
       FROM hr_requests r JOIN employees e ON e.id = r.employee_id LEFT JOIN jobs j ON j.id = e.job_id
       LEFT JOIN LATERAL (SELECT * FROM contracts WHERE employee_id = e.id ORDER BY starts_on DESC LIMIT 1) c ON true
      WHERE r.id = $1`, [id]);
  if (!r) notFound();
  const company = process.env.NEXT_PUBLIC_COMPANY_NAME || "Company";
  const companyAr = process.env.COMPANY_NAME_AR || company;
  const hire = r.hire_date.toISOString().slice(0, 10);
  const end = r.termination_date ? r.termination_date.toISOString().slice(0, 10) : null;
  const total = r.base ? BigInt(r.base) + BigInt(r.allow ?? 0) : null;
  const titleEn = r.kind === "salary_certificate" ? "Salary Certificate" : r.kind === "experience_letter" ? "Experience Certificate" : "To Whom It May Concern";
  const titleAr = r.kind === "salary_certificate" ? "شهادة مفردات مرتب" : r.kind === "experience_letter" ? "شهادة خبرة" : "إلى من يهمه الأمر";
  return (
    <div className="mx-auto max-w-3xl">
      <div className="no-print mb-4 flex justify-end"><PrintButton label={t("common.print")} /></div>
      <article className="space-y-8 rounded-lg border border-rule bg-white p-10 print:border-0 print:p-0">
        <header className="flex justify-between border-b-2 border-ink pb-3"><strong>{company}</strong><strong dir="rtl">{companyAr}</strong></header>
        <section dir="rtl" className="space-y-3 leading-8">
          <h1 className="text-center text-xl font-semibold">{titleAr}</h1>
          <p>تشهد {companyAr} بأن السيد/ة <strong>{r.name_ar || r.name}</strong>{r.national_id && <> حامل/ة الرقم القومي <span className="num">{r.national_id}</span></>}
            {" "}{end ? "قد عمل/ت" : "يعمل/تعمل"} لدينا بوظيفة <strong>{r.job_ar || r.job || "—"}</strong> اعتباراً من <span className="num">{hire}</span>{end && <> حتى <span className="num">{end}</span></>}.</p>
          {r.kind === "salary_certificate" && total !== null && <p>ويتقاضى/تتقاضى إجمالي أجر شهري قدره <span className="num">{money(total)}</span> جنيه مصري.</p>}
          <p>وقد أعطيت له/لها هذه الشهادة بناءً على طلبه/ها دون أدنى مسؤولية على الشركة.</p>
        </section>
        <section dir="ltr" className="space-y-3 leading-7">
          <h1 className="text-center text-xl font-semibold">{titleEn}</h1>
          <p>This is to certify that <strong>{r.name}</strong>{r.national_id && <>, national ID <span className="num">{r.national_id}</span></>}, {end ? "was" : "is"} employed by {company} as <strong>{r.job || "—"}</strong> from <span className="num">{hire}</span>{end ? <> to <span className="num">{end}</span></> : " to date"}.</p>
          {r.kind === "salary_certificate" && total !== null && <p>The employee&apos;s total monthly salary is EGP <span className="num">{money(total)}</span>.</p>}
          <p>This certificate is issued at the employee&apos;s request without any liability on the company.</p>
        </section>
        <footer className="flex justify-between pt-10 text-sm"><span className="num">{today()}</span><span>HR Manager · مدير الموارد البشرية ____________</span></footer>
      </article>
    </div>
  );
}
