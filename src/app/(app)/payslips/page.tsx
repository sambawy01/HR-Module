import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { q } from "@/lib/db";
import { getT } from "@/lib/i18n";
import { Card, Empty, PageHead } from "@/components/ui";
import { money } from "@/lib/format";

export default async function MyPayslips() {
  const u = await requireUser();
  if (!u.employeeId) redirect("/");
  const { t } = await getT();
  const rows = await q<{ id: string; period: string; gross_minor: string; deductions_minor: string; net_minor: string }>(
    "SELECT id, period, gross_minor, deductions_minor, net_minor FROM payslips WHERE employee_id = $1 AND published ORDER BY period DESC", [u.employeeId]);
  return (
    <div>
      <PageHead title={t("nav.payslips")} sub={t("pay.my_sub")} />
      <Card>
        {rows.length === 0 ? <Empty>{t("pay.no_payslips")}</Empty> : (
          <table><thead><tr><th>{t("common.month")}</th><th>{t("pay.gross")}</th><th>{t("pay.deductions")}</th><th>{t("pay.net")}</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}><td className="num font-medium">{r.period}</td><td className="num">{money(r.gross_minor)}</td><td className="num">{money(r.deductions_minor)}</td>
                <td className="num font-medium">{money(r.net_minor)}</td><td><Link className="text-accent" href={`/payslips/${r.id}`}>{t("common.view")} / {t("common.download")}</Link></td></tr>))}</tbody></table>)}
      </Card>
    </div>
  );
}
