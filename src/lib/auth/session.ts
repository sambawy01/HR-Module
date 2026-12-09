import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { one, q } from "../db";
import { can, isRole, type Capability, type Role } from "./roles";

export const COOKIE = "hr_session";
const TTL_HOURS = 12;

function key(): Uint8Array {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  return new TextEncoder().encode(s);
}

export interface User {
  id: number;
  email: string;
  name: string;
  /** The employee's Arabic name, when there is one. */
  nameAr: string;
  role: Role;
  employeeId: number | null;
}

export async function startSession(userId: number, version: number): Promise<void> {
  const token = await new SignJWT({ v: version })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setIssuedAt()
    .setExpirationTime(`${TTL_HOURS}h`)
    .sign(key());
  const jar = await cookies();
  jar.set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE !== "0" && process.env.NODE_ENV === "production",
    path: "/",
    maxAge: TTL_HOURS * 3600,
  });
}

export async function endSession(): Promise<void> {
  const jar = await cookies();
  jar.set(COOKIE, "", { path: "/", maxAge: 0 });
}

/** The signed-in user, or null. A bumped session_version or a switched-off account ends every session at once. */
export async function currentUser(): Promise<User | null> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(), { algorithms: ["HS256"] });
    const row = await one<{ id: string; email: string; name: string; name_ar: string | null; role: string; employee_id: string | null; session_version: number; active: boolean }>(
      "SELECT u.id, u.email, u.name, e.name_ar, u.role, u.employee_id, u.session_version, u.active FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = $1",
      [Number(payload.sub)],
    );
    if (!row || !row.active || row.session_version !== payload.v || !isRole(row.role)) return null;
    return { id: Number(row.id), email: row.email, name: row.name, nameAr: row.name_ar ?? "", role: row.role, employeeId: row.employee_id ? Number(row.employee_id) : null };
  } catch {
    return null;
  }
}

export async function requireUser(cap?: Capability): Promise<User> {
  const u = await currentUser();
  if (!u) redirect("/login");
  if (cap && !can(u.role, cap)) redirect("/?denied=1");
  return u;
}

/** Ids of everyone under `employeeId` in the manager chain (not including them). */
export async function teamIds(employeeId: number | null): Promise<number[]> {
  if (!employeeId) return [];
  const rows = await q<{ id: string }>(
    `WITH RECURSIVE t AS (SELECT id FROM employees WHERE manager_id = $1
       UNION SELECT e.id FROM employees e JOIN t ON e.manager_id = t.id)
     SELECT id FROM t`,
    [employeeId],
  );
  return rows.map((r) => Number(r.id));
}

/** May this user see / act on this employee's records? */
export async function canActOn(u: User, employeeId: number): Promise<boolean> {
  if (can(u.role, "people.view_all")) return true;
  if (u.employeeId === employeeId) return true;
  return (await teamIds(u.employeeId)).includes(employeeId);
}

/** The employee ids this user may see: null means everyone. */
export async function visibleEmployees(u: User): Promise<number[] | null> {
  if (can(u.role, "people.view_all")) return null;
  const team = await teamIds(u.employeeId);
  return u.employeeId ? [u.employeeId, ...team] : team;
}

/** Team members only (excludes the user), or null for everyone. For approval screens. */
export async function approvableEmployees(u: User): Promise<number[] | null> {
  if (can(u.role, "people.view_all")) return null;
  return teamIds(u.employeeId);
}

export async function audit(actorId: number | null, action: string, entity: string, entityId: string | number | null, detail: object = {}): Promise<void> {
  await q("INSERT INTO audit_log (actor_id, action, entity, entity_id, detail) VALUES ($1, $2, $3, $4, $5)", [
    actorId, action, entity, entityId === null ? null : String(entityId), JSON.stringify(detail),
  ]);
}
