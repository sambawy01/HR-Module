/** Integer money helpers (copied from USALI-12 src/finance/money.ts so both round identically). */
const ZERO = BigInt(0), ONE = BigInt(1), TWO = BigInt(2);

/** numerator / denominator rounded half away from zero (PostgreSQL round(numeric)). */
export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= ZERO) throw new RangeError("divRoundHalfUp: denominator must be positive");
  const negative = numerator < ZERO;
  const n = negative ? -numerator : numerator;
  const q = n / denominator, r = n % denominator;
  const rounded = r * TWO >= denominator ? q + ONE : q;
  return negative ? -rounded : rounded;
}

/** 1234567n → "12,345.67" (Latin digits in both languages). */
export function formatMinor(minor: bigint | number | string, decimals = 2): string {
  const v = BigInt(minor);
  const neg = v < ZERO, a = neg ? -v : v;
  const scale = BigInt(10 ** decimals);
  const whole = (a / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (a % scale).toString().padStart(decimals, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

/** "1,234.5" → 123450n. Refuses anything that is not a plain positive amount. */
export function parseAmountToMinor(s: string): bigint {
  const t = String(s).replace(/,/g, "").trim();
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) throw new RangeError(`not an amount: ${JSON.stringify(s)}`);
  return BigInt(m[1]) * BigInt(100) + BigInt((m[2] ?? "").padEnd(2, "0"));
}
