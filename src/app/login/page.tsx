import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth/session";
import { getT } from "@/lib/i18n";
import { signIn, toggleLocale } from "../actions";

export const dynamic = "force-dynamic";

export default async function Login({ searchParams }: { searchParams: Promise<{ e?: string }> }) {
  if (await currentUser()) redirect("/");
  const { t } = await getT();
  const { e } = await searchParams;
  const demo = process.env.DEMO_MODE === "1";
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="text-2xl font-semibold">{process.env.NEXT_PUBLIC_COMPANY_NAME || t("app.name")}</div>
          <div className="text-ink-2">{t("app.tagline")}</div>
        </div>
        <form action={signIn} className="space-y-4 rounded-lg border border-rule bg-surface p-6">
          <h1 className="text-lg font-semibold">{t("login.title")}</h1>
          {e && <p role="alert" className="rounded bg-bad-wash px-3 py-2 text-bad">{t(e === "locked" ? "login.locked" : "login.failed")}</p>}
          <label className="block">
            <span className="mb-1 block text-xs text-ink-2">{t("login.email")}</span>
            <input name="email" type="email" autoComplete="username" required dir="ltr" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-ink-2">{t("login.password")}</span>
            <input name="password" type="password" autoComplete="current-password" required dir="ltr" />
          </label>
          <button className="w-full rounded-md bg-accent py-2 font-medium text-accent-ink">{t("login.submit")}</button>
        </form>
        {demo && (
          <div className="mt-4 rounded-lg border border-rule bg-surface p-4 text-sm">
            <div className="mb-2 font-medium">{t("login.demo", { pw: "Demo-2026!" })}</div>
            <ul dir="ltr" className="num space-y-1 text-xs text-ink-2">
              <li>admin@demo.local — Administrator</li>
              <li>ceo@demo.local — Executive</li>
              <li>hr@demo.local — HR</li>
              <li>finance@demo.local — Finance</li>
              <li>ops.manager@demo.local — Manager</li>
              <li>employee@demo.local — Employee</li>
            </ul>
          </div>
        )}
        <form action={toggleLocale} className="mt-4 text-center">
          <button className="text-sm text-accent underline">{t("common.language")}</button>
        </form>
      </div>
    </main>
  );
}
