import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser, audit } from "@/lib/auth/session";
import { one, q } from "@/lib/db";
import { getT, pick, type Key } from "@/lib/i18n";
import { Badge, Button, Card, PageHead } from "@/components/ui";
import { localDay, localTime } from "@/lib/time";
import { ClockClient } from "./clock-client";

const CONSENT_VERSION = "2026-12-v1";
const FLAGS = ["outside_geofence", "poor_accuracy", "no_location", "no_selfie", "face_mismatch", "face_not_enrolled", "no_face_detected",
  "phone_not_allowed", "no_location_consent", "failed", "too_soon"] as const;

async function giveConsent(fd: FormData) {
  "use server";
  const u = await requireUser();
  if (!u.employeeId) redirect("/");
  for (const kind of ["location", "selfie"] as const) {
    if (fd.get(kind) === "on") {
      await q(`INSERT INTO consents (employee_id, kind, text_version, recorded_by) VALUES ($1, $2, $3, $4)
               ON CONFLICT (employee_id, kind) WHERE withdrawn_at IS NULL DO NOTHING`, [u.employeeId, kind, CONSENT_VERSION, u.id]);
      await audit(u.id, "consent.given", "employee", u.employeeId, { kind });
    }
  }
  revalidatePath("/clock");
}

export default async function ClockPage() {
  const u = await requireUser();
  if (!u.employeeId) redirect("/");
  const { t, locale } = await getT();
  const e = await one<{ name: string; site_name: string; site_name_ar: string; timezone: string; require_selfie: boolean; face_check: string; allow_phone: boolean; field_staff: boolean }>(
    `SELECT e.name, s.name AS site_name, s.name_ar AS site_name_ar, s.timezone, s.require_selfie, s.face_check, s.allow_phone, e.field_staff
       FROM employees e JOIN sites s ON s.id = e.site_id WHERE e.id = $1`, [u.employeeId]);
  if (!e) redirect("/");
  const consents = new Set((await q<{ kind: string }>("SELECT kind FROM consents WHERE employee_id = $1 AND withdrawn_at IS NULL", [u.employeeId])).map((c) => c.kind));
  const enrolled = !!(await one("SELECT 1 FROM face_profiles WHERE employee_id = $1", [u.employeeId]));
  const day = localDay(new Date(), e.timezone);
  const shift = await one<{ starts_at: Date; ends_at: Date }>("SELECT starts_at, ends_at FROM shifts WHERE employee_id = $1 AND day = $2", [u.employeeId, day]);
  const punches = await q<{ at: Date; direction: string; source: string; verdict: string; flags: string[] }>(
    `SELECT at, direction, source, verdict, flags FROM punches WHERE employee_id = $1 AND at > now() - interval '20 hours' ORDER BY at DESC LIMIT 10`, [u.employeeId]);
  const needConsent = !consents.has("location") || (e.require_selfie && !consents.has("selfie"));
  const withFace = e.face_check !== "off" && enrolled && consents.has("face");
  const flagLabels = Object.fromEntries(FLAGS.map((f) => [f, t(`flag.${f}` as Key)]));

  return (
    <div className="mx-auto max-w-lg">
      <PageHead title={t("clock.title")} sub={`${pick(locale, e.site_name, e.site_name_ar)} · ${day}`} />
      <Card>
        <div className="mb-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-ink-2">{t("clock.today_shift")}</div>
            <div className="num text-lg">{shift ? `${localTime(shift.starts_at, e.timezone)} – ${localTime(shift.ends_at, e.timezone)}` : t("clock.no_shift")}</div>
          </div>
          {e.field_staff && <Badge tone="info">{t("clock.field_staff")}</Badge>}
        </div>
        {!e.allow_phone ? (
          <p className="rounded bg-warn-wash px-3 py-2 text-warn">{t("clock.phone_off")}</p>
        ) : needConsent ? (
          <form action={giveConsent} className="space-y-3">
            <p className="font-medium">{t("clock.consent_title")}</p>
            <p className="text-sm text-ink-2">{t("clock.consent_text")}</p>
            <label className="flex items-start gap-2"><input type="checkbox" name="location" defaultChecked required /> <span>{t("clock.consent_location")}</span></label>
            {e.require_selfie && <label className="flex items-start gap-2"><input type="checkbox" name="selfie" defaultChecked required /> <span>{t("clock.consent_selfie")}</span></label>}
            <Button>{t("clock.consent_agree")}</Button>
          </form>
        ) : (
          <ClockClient
            needSelfie={e.require_selfie}
            withFace={withFace}
            flagLabels={flagLabels}
            labels={{
              checkIn: t("clock.in"), checkOut: t("clock.out"), locating: t("clock.locating"), sending: t("clock.sending"),
              starting: t("clock.camera_starting"), noCamera: t("clock.no_camera"), ready: withFace ? t("clock.camera_face") : t("clock.camera_ready"),
              accepted: t("clock.accepted"), flagged: t("clock.flagged"), rejected: t("clock.rejected"), noLocation: t("flag.no_location"), failed: t("flag.failed"),
            }}
          />
        )}
        {e.face_check !== "off" && !withFace && !needConsent && <p className="mt-3 text-xs text-ink-2">{t("clock.face_not_set")}</p>}
      </Card>
      <Card title={t("clock.recent")}>
        {punches.length === 0 ? <p className="text-ink-2">{t("common.empty")}</p> : (
          <table>
            <tbody>
              {punches.map((p, i) => (
                <tr key={i}>
                  <td className="num">{localDay(p.at, e.timezone)} {localTime(p.at, e.timezone)}</td>
                  <td>{t(`dir.${p.direction}` as Key)}</td>
                  <td>{t(`source.${p.source}` as Key)}</td>
                  <td><Badge tone={p.verdict === "accepted" ? "good" : p.verdict === "flagged" ? "warn" : "bad"}>{t(`verdict.${p.verdict}` as Key)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
