import { NextResponse } from "next/server";
import { currentUser, audit } from "@/lib/auth/session";
import { can } from "@/lib/auth/roles";
import { one, tx } from "@/lib/db";
import { consistentSamples, isDescriptor, meanDescriptor } from "@/lib/hr/face";
import { rulesOn, today } from "@/lib/hr/store";

/**
 * HR enrols a face with the employee in front of the camera: three samples that
 * must agree with each other, averaged into one descriptor. Needs the employee's
 * written face consent, recorded in the same step.
 */
export async function POST(req: Request) {
  const u = await currentUser();
  if (!u || !can(u.role, "people.edit")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { employeeId?: number; samples?: unknown[]; consent?: boolean } | null;
  const id = Number(body?.employeeId);
  const samples = Array.isArray(body?.samples) ? body.samples.filter(isDescriptor) : [];
  if (!Number.isInteger(id) || samples.length < 3) return NextResponse.json({ error: "need_three_samples" }, { status: 400 });
  if (body?.consent !== true) return NextResponse.json({ error: "consent_required" }, { status: 400 });
  if (!(await one("SELECT 1 FROM employees WHERE id = $1", [id]))) return NextResponse.json({ error: "unknown_employee" }, { status: 404 });
  const rules = await rulesOn(today());
  if (!consistentSamples(samples, rules.faceMatchThreshold)) return NextResponse.json({ error: "samples_disagree" }, { status: 422 });
  const d = meanDescriptor(samples);
  await tx(async (c) => {
    await c.query(`INSERT INTO consents (employee_id, kind, text_version, recorded_by) VALUES ($1, 'face', '2026-12-v1', $2)
                   ON CONFLICT (employee_id, kind) WHERE withdrawn_at IS NULL DO NOTHING`, [id, u.id]);
    await c.query(`INSERT INTO face_profiles (employee_id, descriptor, samples, enrolled_by) VALUES ($1, $2, $3, $4)
                   ON CONFLICT (employee_id) DO UPDATE SET descriptor = EXCLUDED.descriptor, samples = EXCLUDED.samples,
                     enrolled_by = EXCLUDED.enrolled_by, enrolled_at = now()`, [id, d, samples.length, u.id]);
  });
  await audit(u.id, "face.enrolled", "employee", id, { samples: samples.length });
  return NextResponse.json({ ok: true });
}

/** Withdrawing face consent deletes the descriptor. */
export async function DELETE(req: Request) {
  const u = await currentUser();
  if (!u || !can(u.role, "people.edit")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const id = Number(new URL(req.url).searchParams.get("employeeId"));
  await tx(async (c) => {
    await c.query("DELETE FROM face_profiles WHERE employee_id = $1", [id]);
    await c.query("UPDATE consents SET withdrawn_at = now() WHERE employee_id = $1 AND kind = 'face' AND withdrawn_at IS NULL", [id]);
  });
  await audit(u.id, "face.removed", "employee", id);
  return NextResponse.json({ ok: true });
}
