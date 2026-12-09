import { NextResponse } from "next/server";
import { accrueLeave, purgeBiometrics, recomputeAttendance, today } from "@/lib/hr/store";
import { addDays } from "@/lib/time";

/**
 * Once a day (Vercel cron, or the Docker image's built-in scheduler):
 *  - recompute the last 3 days' attendance (late device uploads, approved leave)
 *  - on the 1st of the month, add that month's leave accrual
 *  - remove selfies and exact locations past the retention period
 * Protected by CRON_SECRET (Authorization: Bearer …).
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const d = today();
  const days = await recomputeAttendance(null, addDays(d, -3), addDays(d, -1));
  const accrued = await accrueLeave(d.slice(0, 7));
  const purged = await purgeBiometrics();
  return NextResponse.json({ ok: true, days, accrued, purged });
}
