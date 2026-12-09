import { NextResponse } from "next/server";
import { currentUser, audit } from "@/lib/auth/session";
import { one, tx } from "@/lib/db";
import { judgePhonePunch } from "@/lib/hr/punch";
import { isDescriptor } from "@/lib/hr/face";
import { validCoordinate } from "@/lib/hr/geo";
import { recomputeAttendance, rulesOn, storeFile } from "@/lib/hr/store";
import { addDays, localDay } from "@/lib/time";

/** A phone check-in or check-out. The server decides the verdict; the phone only reports. */
export async function POST(req: Request) {
  const u = await currentUser();
  if (!u?.employeeId) return NextResponse.json({ error: "not_signed_in" }, { status: 401 });
  const fd = await req.formData();
  const direction = fd.get("direction") === "out" ? "out" : "in";
  const lat = fd.get("latitude") ? Number(fd.get("latitude")) : null;
  const lon = fd.get("longitude") ? Number(fd.get("longitude")) : null;
  const acc = fd.get("accuracy") ? Number(fd.get("accuracy")) : null;
  const coordsOk = lat !== null && lon !== null && validCoordinate(lat, lon);
  let descriptor: number[] | null = null;
  try {
    const raw = fd.get("descriptor");
    if (typeof raw === "string") { const d = JSON.parse(raw); if (isDescriptor(d)) descriptor = d; }
  } catch { /* ignored: treated as no face */ }
  const selfie = fd.get("selfie");
  const hasSelfie = selfie instanceof File && selfie.size > 0;

  const e = await one<{ site_id: string; timezone: string; latitude: number | null; longitude: number | null; geofence_m: number; outside_fence: "flag" | "reject";
    allow_phone: boolean; require_selfie: boolean; face_check: "off" | "flag" | "reject"; field_staff: boolean; status: string }>(
    `SELECT e.site_id, s.timezone, s.latitude, s.longitude, s.geofence_m, s.outside_fence, s.allow_phone, s.require_selfie, s.face_check,
            e.field_staff, e.status FROM employees e JOIN sites s ON s.id = e.site_id WHERE e.id = $1`, [u.employeeId]);
  if (!e || e.status !== "active") return NextResponse.json({ error: "not_active" }, { status: 403 });

  const last = await one<{ at: Date }>("SELECT at FROM punches WHERE employee_id = $1 AND source = 'phone' ORDER BY at DESC LIMIT 1", [u.employeeId]);
  if (last && Date.now() - last.at.getTime() < 60_000) return NextResponse.json({ verdict: "rejected", flags: ["too_soon"] }, { status: 429 });

  const consents = await one<{ loc: boolean; face: boolean }>(
    `SELECT bool_or(kind = 'location') AS loc, bool_or(kind = 'face') AS face FROM consents WHERE employee_id = $1 AND withdrawn_at IS NULL`, [u.employeeId]);
  const profile = await one<{ descriptor: number[] }>("SELECT descriptor FROM face_profiles WHERE employee_id = $1", [u.employeeId]);
  const rules = await rulesOn(localDay(new Date(), e.timezone));

  const j = judgePhonePunch(
    { latitude: e.latitude, longitude: e.longitude, geofenceM: e.geofence_m, outsideFence: e.outside_fence, allowPhone: e.allow_phone,
      requireSelfie: e.require_selfie, faceCheck: e.face_check },
    { latitude: coordsOk ? lat : null, longitude: coordsOk ? lon : null, accuracyM: acc !== null && Number.isFinite(acc) ? acc : null, hasSelfie, descriptor },
    { fieldStaff: e.field_staff, locationConsent: !!consents?.loc, faceConsent: !!consents?.face, enrolled: profile?.descriptor ?? null,
      faceThreshold: rules.faceMatchThreshold, maxAccuracyM: rules.maxGpsAccuracyM },
  );

  const at = new Date();
  await tx(async (c) => {
    const selfieId = hasSelfie && j.verdict !== "rejected" ? await storeFile(c, selfie as File, { visibility: "hr", employeeId: u.employeeId, by: u.id }).catch(() => null) : null;
    await c.query(
      `INSERT INTO punches (employee_id, at, direction, source, site_id, latitude, longitude, accuracy_m, distance_m, selfie_file_id, face_distance, verdict, flags, created_by)
       VALUES ($1, $2, $3, 'phone', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [u.employeeId, at, direction, e.site_id, coordsOk ? lat : null, coordsOk ? lon : null, acc, j.distanceM, selfieId, j.faceDistance, j.verdict, j.flags, u.id]);
  });
  await audit(u.id, `punch.${j.verdict}`, "employee", u.employeeId, { direction, flags: j.flags });
  if (j.verdict !== "rejected") {
    const d = localDay(at, e.timezone);
    await recomputeAttendance([u.employeeId], addDays(d, -1), d);
  }
  return NextResponse.json({ verdict: j.verdict, flags: j.flags, at: at.toISOString() }, { status: j.verdict === "rejected" ? 422 : 201 });
}
