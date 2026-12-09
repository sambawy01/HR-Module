import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { getT, pick, type Key } from "@/lib/i18n";
import { signOut, toggleLocale } from "../actions";

export const dynamic = "force-dynamic";

type Item = { href: string; key: Key; show: boolean };

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const u = await requireUser();
  const { t, locale } = await getT();
  const r = u.role;
  const hasEmp = u.employeeId !== null;
  const sections: { title: Key; items: Item[] }[] = [
    { title: "nav.section.me", items: [
      { href: "/", key: "nav.home", show: true },
      { href: "/clock", key: "nav.clock", show: hasEmp },
      { href: "/profile", key: "nav.profile", show: hasEmp },
      { href: "/payslips", key: "nav.payslips", show: hasEmp },
    ] },
    { title: "nav.section.work", items: [
      { href: "/attendance", key: "nav.attendance", show: true },
      { href: "/leave", key: "nav.leave", show: true },
      { href: "/requests", key: "nav.requests", show: true },
      { href: "/shifts", key: "nav.shifts", show: can(r, "attendance.review") },
    ] },
    { title: "nav.section.grow", items: [
      { href: "/performance", key: "nav.performance", show: true },
      { href: "/surveys", key: "nav.surveys", show: true },
      { href: "/learning", key: "nav.learning", show: true },
      { href: "/policies", key: "nav.policies", show: true },
    ] },
    { title: "nav.section.admin", items: [
      { href: "/people", key: "nav.people", show: can(r, "team.view") || can(r, "people.view_all") },
      { href: "/payroll", key: "nav.payroll", show: can(r, "payroll.run") || can(r, "payroll.view") },
      { href: "/settings", key: "nav.settings", show: can(r, "settings.manage") },
    ] },
  ];
  return (
    <div className="min-h-screen md:flex">
      <aside className="no-print border-e border-rule bg-surface md:sticky md:top-0 md:h-screen md:w-60 md:shrink-0 md:overflow-y-auto">
        <div className="border-b border-wash px-4 py-4">
          <div className="font-semibold">{process.env.NEXT_PUBLIC_COMPANY_NAME || t("app.name")}</div>
          <div className="text-xs text-ink-2">{pick(locale, u.name, u.nameAr)} · {t(`role.${u.role}` as Key)}</div>
        </div>
        <nav className="flex gap-4 overflow-x-auto px-2 py-2 md:block md:space-y-4 md:py-4">
          {sections.map((s) => {
            const items = s.items.filter((i) => i.show);
            if (!items.length) return null;
            return (
              <div key={s.title} className="shrink-0">
                <div className="hidden px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2 md:block">{t(s.title)}</div>
                <ul className="flex gap-1 md:block md:space-y-0.5">
                  {items.map((i) => (
                    <li key={i.href}>
                      <Link href={i.href} className="block whitespace-nowrap rounded px-2 py-1.5 hover:bg-wash">{t(i.key)}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </nav>
        <div className="flex gap-3 border-t border-wash px-4 py-3 text-sm">
          <form action={toggleLocale}><button className="text-accent">{t("common.language")}</button></form>
          <form action={signOut}><button className="text-ink-2">{t("common.signout")}</button></form>
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-8">{children}</main>
    </div>
  );
}
