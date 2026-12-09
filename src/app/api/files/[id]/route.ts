import { currentUser, canActOn } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one } from "@/lib/db";

/**
 * Serves a stored file only to someone allowed to see it:
 *   public   — anyone signed in (policies, course material)
 *   employee — that employee, and HR / executives (personal documents, payslip letters)
 *   hr       — HR / executives, and a manager reviewing their own team (check-in selfies)
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const u = await currentUser();
  if (!u) return new Response("sign in", { status: 401 });
  const { id } = await ctx.params;
  if (!/^\d+$/.test(id)) return new Response("not found", { status: 404 });
  const f = await one<{ filename: string; mime: string; content: Buffer; visibility: string; employee_id: string | null }>(
    "SELECT filename, mime, content, visibility, employee_id FROM files WHERE id = $1", [id]);
  if (!f) return new Response("not found", { status: 404 });
  const emp = f.employee_id ? Number(f.employee_id) : null;
  let ok = f.visibility === "public" || can(u.role, "people.view_all");
  if (!ok && f.visibility === "employee") ok = emp !== null && emp === u.employeeId;
  if (!ok && f.visibility === "hr") ok = emp !== null && emp !== u.employeeId && can(u.role, "attendance.review") && (await canActOn(u, emp));
  if (!ok) return new Response("forbidden", { status: 403 });
  const inline = f.mime.startsWith("image/") || f.mime === "application/pdf";
  const download = new URL(req.url).searchParams.get("download") === "1";
  return new Response(new Uint8Array(f.content), {
    headers: {
      "content-type": f.mime,
      "content-disposition": `${inline && !download ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
      "cache-control": "private, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}
