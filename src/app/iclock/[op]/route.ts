import { one, q, tx } from "@/lib/db";
import { handshake, parseAttLog } from "@/lib/hr/adms";
import { recomputeAttendance } from "@/lib/hr/store";
import { addDays, localDay } from "@/lib/time";

/**
 * ZKTeco face / fingerprint clocks (ADMS push). Point the clock's "Cloud server"
 * setting at this app's address; register its serial number under Settings →
 * Devices. An unknown serial gets 404 and nothing is stored.
 */
const text = (status: number, body: string) => new Response(body, { status, headers: { "content-type": "text/plain" } });

async function device(req: Request) {
  const sn = new URL(req.url).searchParams.get("SN") ?? "";
  if (!/^[A-Za-z0-9_-]{4,40}$/.test(sn)) return null;
  const d = await one<{ id: string; site_id: string; timezone: string; serial: string }>(
    `SELECT d.id, d.site_id, s.timezone, d.serial FROM devices d JOIN sites s ON s.id = d.site_id WHERE d.serial = $1 AND d.active`, [sn]);
  if (d) await q("UPDATE devices SET last_seen_at = now(), last_ip = $2 WHERE id = $1", [d.id, req.headers.get("x-forwarded-for")?.split(",")[0] ?? null]);
  return d;
}

export async function GET(req: Request, ctx: { params: Promise<{ op: string }> }) {
  const { op } = await ctx.params;
  const d = await device(req);
  if (!d) return text(404, "unknown device");
  if (op === "cdata") return text(200, handshake(d.serial));
  return text(200, "OK"); // getrequest, ping: no commands are ever queued
}

export async function POST(req: Request, ctx: { params: Promise<{ op: string }> }) {
  const { op } = await ctx.params;
  const d = await device(req);
  if (!d) return text(404, "unknown device");
  const body = await req.text();
  if (op !== "cdata" || (new URL(req.url).searchParams.get("table") ?? "").toUpperCase() !== "ATTLOG") {
    return text(200, `OK: ${body.split(/\r?\n/).filter(Boolean).length}`);
  }
  const { logs, lines } = parseAttLog(body, d.timezone);
  const pins = [...new Set(logs.map((l) => l.pin))];
  const emps = pins.length ? await q<{ id: string; device_pin: number }>("SELECT id, device_pin FROM employees WHERE device_pin = ANY($1)", [pins]) : [];
  const byPin = new Map(emps.map((e) => [e.device_pin, Number(e.id)]));
  const touched = new Set<number>();
  let minDay: string | null = null, maxDay: string | null = null;
  await tx(async (c) => {
    for (const l of logs) {
      const eid = byPin.get(l.pin);
      if (!eid) continue;
      const r = await c.query(
        `INSERT INTO punches (employee_id, at, direction, source, site_id, device_id, device_verify, verdict)
         VALUES ($1, $2, $3, 'device', $4, $5, $6, 'accepted') ON CONFLICT (employee_id, at, source) DO NOTHING`,
        [eid, l.at, l.direction, d.site_id, d.id, l.verify]);
      if (r.rowCount) {
        touched.add(eid);
        const day = localDay(l.at, d.timezone);
        if (!minDay || day < minDay) minDay = day;
        if (!maxDay || day > maxDay) maxDay = day;
      }
    }
  });
  if (touched.size && minDay && maxDay) await recomputeAttendance([...touched], addDays(minDay, -1), maxDay);
  // "OK: n" for every line received (stored now or before): the clock then stops resending them.
  return text(200, `OK: ${lines}`);
}
