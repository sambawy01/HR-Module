/**
 * English / Arabic. Every entry is a pair [en, ar], so a string cannot exist in
 * one language only. Digits stay Latin in both languages.
 */
import { cookies } from "next/headers";
import { common } from "./common";
import { modules } from "./modules";

export type Locale = "en" | "ar";
const DICT: Record<string, readonly [string, string]> = { ...common, ...modules };
export type Key = keyof typeof common | keyof typeof modules;

export async function getLocale(): Promise<Locale> {
  const jar = await cookies();
  return jar.get("locale")?.value === "ar" ? "ar" : "en";
}

export type T = (key: Key, vars?: Record<string, string | number>) => string;

export function translator(locale: Locale): T {
  return (key, vars) => {
    const pair = DICT[key];
    let s = pair ? pair[locale === "ar" ? 1 : 0] : key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
    return s;
  };
}

export async function getT(): Promise<{ t: T; locale: Locale }> {
  const locale = await getLocale();
  return { t: translator(locale), locale };
}

/** Pick the Arabic name when the page is Arabic and one exists. */
export function pick(locale: Locale, en: string, ar: string | null | undefined): string {
  return locale === "ar" && ar ? ar : en;
}

export function hasKey(k: string): k is Key {
  return k in DICT;
}
