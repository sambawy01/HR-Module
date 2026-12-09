/**
 * Face descriptors: 128 numbers from face-api's recognition net, computed on the
 * phone. Only the numbers are stored, never a face photo, and only with consent.
 *
 * ⚠ A descriptor sent by a phone is a claim, not a proof: a tampered client can
 * send any numbers. That is why the selfie is kept (for 90 days) next to every
 * phone punch for review, and why a ZKTeco face clock is the strong path.
 */
export const DESCRIPTOR_LENGTH = 128;

export function isDescriptor(v: unknown): v is number[] {
  return Array.isArray(v) && v.length === DESCRIPTOR_LENGTH
    && v.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) < 10);
}

export function euclidean(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) throw new Error("descriptor length mismatch");
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}

/** Running mean of an enrolled descriptor and a new sample. */
export function mergeDescriptor(current: readonly number[], samples: number, next: readonly number[]): number[] {
  return current.map((v, i) => (v * samples + next[i]) / (samples + 1));
}

/** Several samples taken at enrolment must agree with each other before they are averaged. */
export function consistentSamples(samples: readonly (readonly number[])[], threshold: number): boolean {
  for (let i = 0; i < samples.length; i++)
    for (let j = i + 1; j < samples.length; j++)
      if (euclidean(samples[i], samples[j]) > threshold) return false;
  return true;
}

export function meanDescriptor(samples: readonly (readonly number[])[]): number[] {
  const out = new Array<number>(DESCRIPTOR_LENGTH).fill(0);
  for (const s of samples) for (let i = 0; i < DESCRIPTOR_LENGTH; i++) out[i] += s[i] / samples.length;
  return out;
}
