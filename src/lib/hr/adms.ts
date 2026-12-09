/**
 * ZKTeco ADMS ("push") protocol, as spoken by face and fingerprint clocks
 * (pattern from Pyra-ERP engine/src/http/device-routes.ts):
 *   GET  /iclock/cdata?SN=…                 handshake: the server's options
 *   POST /iclock/cdata?SN=…&table=ATTLOG    punches, one per line, tab-separated:
 *        PIN \t YYYY-MM-DD HH:MM:SS \t status \t verify \t …
 *   GET  /iclock/getrequest?SN=…            "any commands?" → "OK"
 * The time on the line is the clock's local wall time (the site's zone).
 * Status 0 = check-in, 1 = check-out, others (breaks, overtime) are treated as auto.
 * Verify 15 = face, 1 = fingerprint, 0 = password/card.
 */
import { zonedToUtc } from "../time";

export interface AttLog { pin: number; at: Date; direction: "in" | "out" | "auto"; verify: number | null; raw: string }

export function handshake(serial: string): string {
  return [
    `GET OPTION FROM: ${serial}`, "ATTLOGStamp=None", "OPERLOGStamp=9999", "ATTPHOTOStamp=None",
    "ErrorDelay=30", "Delay=10", "TransTimes=00:00;14:05", "TransInterval=1",
    "TransFlag=TransData AttLog", "Realtime=1", "Encrypt=None",
  ].join("\n") + "\n";
}

export function parseAttLog(body: string, tz: string): { logs: AttLog[]; skipped: number; lines: number } {
  const lines = body.split(/\r?\n/).filter((l) => l.trim() !== "");
  const logs: AttLog[] = [];
  let skipped = 0;
  for (const line of lines.slice(0, 5000)) {
    const f = line.split("\t");
    const pin = Number((f[0] ?? "").trim());
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec((f[1] ?? "").trim());
    if (!Number.isInteger(pin) || pin < 1 || pin > 999_999_999 || !m) { skipped++; continue; }
    let at: Date;
    try { at = zonedToUtc(m[1], m[2], tz); } catch { skipped++; continue; }
    const status = /^\d+$/.test(f[2] ?? "") ? Number(f[2]) : null;
    const verify = /^\d+$/.test(f[3] ?? "") ? Number(f[3]) : null;
    logs.push({ pin, at, direction: status === 0 ? "in" : status === 1 ? "out" : "auto", verify, raw: line });
  }
  return { logs, skipped, lines: lines.length };
}
