"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { one, q } from "@/lib/db";
import { verifyPassword } from "@/lib/auth/password";
import { endSession, startSession } from "@/lib/auth/session";

export async function toggleLocale(): Promise<void> {
  const jar = await cookies();
  jar.set("locale", jar.get("locale")?.value === "ar" ? "en" : "ar", { path: "/", maxAge: 365 * 86400, sameSite: "lax" });
  const back = (await headers()).get("referer");
  redirect(back && new URL(back).pathname.startsWith("/") ? new URL(back).pathname + new URL(back).search : "/");
}

export async function signOut(): Promise<void> {
  await endSession();
  redirect("/login");
}

const LOCK_AFTER = 8;

export async function signIn(fd: FormData): Promise<void> {
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const password = String(fd.get("password") ?? "");
  const u = await one<{ id: string; password_hash: string; session_version: number; active: boolean; failed_logins: number; locked: boolean; role: string }>(
    `SELECT id, password_hash, session_version, active, failed_logins, role,
            (locked_until IS NOT NULL AND locked_until > now()) AS locked
       FROM users WHERE email = $1`, [email]);
  if (u?.locked) redirect("/login?e=locked");
  const ok = !!u && u.active && (await verifyPassword(password, u.password_hash));
  if (!ok) {
    if (u) {
      await q(`UPDATE users SET failed_logins = failed_logins + 1,
                 locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + interval '15 minutes' ELSE locked_until END
               WHERE id = $1`, [u.id, LOCK_AFTER]);
    }
    redirect("/login?e=failed");
  }
  await q("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1", [u.id]);
  await startSession(Number(u.id), u.session_version);
  redirect(u.role === "employee" ? "/clock" : "/");
}
