import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";

/** "My profile" is the employee's own record, shown with self-service rights. */
export default async function MyProfile() {
  const u = await requireUser();
  redirect(u.employeeId ? `/people/${u.employeeId}` : "/");
}
