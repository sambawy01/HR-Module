/** Display helpers. Digits are Latin in both languages. */
export function hm(min: number): string {
  if (!min) return "–";
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}` : `0:${String(m).padStart(2, "0")}`;
}

export function money(minor: bigint | number | string | null | undefined): string {
  if (minor === null || minor === undefined) return "–";
  const v = BigInt(minor);
  const neg = v < BigInt(0), a = neg ? -v : v;
  const whole = (a / BigInt(100)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${whole}.${(a % BigInt(100)).toString().padStart(2, "0")}`;
}

export function n2(v: number | string | null | undefined): string {
  if (v === null || v === undefined) return "–";
  return Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function str(fd: FormData, k: string): string {
  return String(fd.get(k) ?? "").trim();
}

export function optStr(fd: FormData, k: string): string | null {
  const v = str(fd, k);
  return v === "" ? null : v;
}

export function int(fd: FormData, k: string): number | null {
  const v = str(fd, k);
  if (v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}

/** Redirect target with a flash message, kept on the same page. */
export function withMsg(path: string, key: "msg" | "err", value: string): string {
  const u = new URL(path, "http://x");
  u.searchParams.set(key, value);
  return u.pathname + u.search;
}
