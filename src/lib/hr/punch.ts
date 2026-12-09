/**
 * Judging a phone check-in before it is stored: inside the site's geofence? good
 * GPS? a selfie? does the face match the enrolled one? Each failed check either
 * flags the punch for a manager to review or refuses it, per the site's settings.
 */
import { distanceMetres } from "./geo";
import { euclidean } from "./face";

export interface SitePolicy {
  latitude: number | null;
  longitude: number | null;
  geofenceM: number;
  outsideFence: "flag" | "reject";
  allowPhone: boolean;
  requireSelfie: boolean;
  faceCheck: "off" | "flag" | "reject";
}

export interface PhonePunch {
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
  hasSelfie: boolean;
  descriptor: readonly number[] | null;
}

export interface PunchContext {
  fieldStaff: boolean;
  locationConsent: boolean;
  faceConsent: boolean;
  enrolled: readonly number[] | null;
  faceThreshold: number;
  maxAccuracyM: number;
}

export type Verdict = "accepted" | "flagged" | "rejected";
export interface PunchJudgement { verdict: Verdict; flags: string[]; distanceM: number | null; faceDistance: number | null }

export function judgePhonePunch(site: SitePolicy, p: PhonePunch, ctx: PunchContext): PunchJudgement {
  const flags: string[] = [];
  let reject = false;
  if (!site.allowPhone) return { verdict: "rejected", flags: ["phone_not_allowed"], distanceM: null, faceDistance: null };
  if (!ctx.locationConsent) return { verdict: "rejected", flags: ["no_location_consent"], distanceM: null, faceDistance: null };

  let distance: number | null = null;
  if (p.latitude === null || p.longitude === null) {
    flags.push("no_location");
    if (!ctx.fieldStaff && site.outsideFence === "reject") reject = true;
  } else {
    if (site.latitude !== null && site.longitude !== null) {
      distance = Math.round(distanceMetres(site.latitude, site.longitude, p.latitude, p.longitude));
    }
    if (p.accuracyM !== null && p.accuracyM > ctx.maxAccuracyM) flags.push("poor_accuracy");
    if (!ctx.fieldStaff && distance !== null) {
      // The phone's own uncertainty is given the benefit of the doubt, up to the allowed accuracy.
      const slack = Math.min(p.accuracyM ?? 0, ctx.maxAccuracyM);
      if (distance - slack > site.geofenceM) {
        flags.push("outside_geofence");
        if (site.outsideFence === "reject") reject = true;
      }
    }
  }

  if (site.requireSelfie && !p.hasSelfie) { flags.push("no_selfie"); reject = true; }

  let faceDistance: number | null = null;
  if (site.faceCheck !== "off") {
    if (!ctx.faceConsent || !ctx.enrolled) flags.push("face_not_enrolled");
    else if (!p.descriptor) { flags.push("no_face_detected"); if (site.faceCheck === "reject") reject = true; }
    else {
      faceDistance = Math.round(euclidean(ctx.enrolled, p.descriptor) * 1000) / 1000;
      if (faceDistance > ctx.faceThreshold) { flags.push("face_mismatch"); if (site.faceCheck === "reject") reject = true; }
    }
  }
  return { verdict: reject ? "rejected" : flags.length ? "flagged" : "accepted", flags, distanceM: distance, faceDistance };
}
