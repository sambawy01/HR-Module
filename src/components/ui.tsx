import Link from "next/link";
import type { ReactNode } from "react";

export function PageHead({ title, sub, actions }: { title: string; sub?: string; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold">{title}</h1>
        {sub && <p className="text-ink-2">{sub}</p>}
      </div>
      {actions && <div className="no-print flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, children, actions, className = "" }: { title?: string; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={`mb-5 rounded-lg border border-rule bg-surface ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 border-b border-wash px-4 py-3">
          {title && <h2 className="font-semibold">{title}</h2>}
          {actions}
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: string; tone?: Tone }) {
  return (
    <div className="rounded-lg border border-rule bg-surface p-4">
      <div className="text-xs text-ink-2">{label}</div>
      <div className={`num mt-1 text-2xl font-medium ${tone ? TONE_TEXT[tone] : ""}`}>{value}</div>
      {hint && <div className="mt-1 text-xs text-ink-2">{hint}</div>}
    </div>
  );
}

export function Stats({ children }: { children: ReactNode }) {
  return <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">{children}</div>;
}

export type Tone = "good" | "warn" | "bad" | "info" | "plain";
const TONE_TEXT: Record<Tone, string> = { good: "text-good", warn: "text-warn", bad: "text-bad", info: "text-accent", plain: "" };
const TONE_BADGE: Record<Tone, string> = {
  good: "bg-good-wash text-good",
  warn: "bg-warn-wash text-warn",
  bad: "bg-bad-wash text-bad",
  info: "bg-accent-wash text-accent",
  plain: "bg-wash text-ink-2",
};

export function Badge({ tone = "plain", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium whitespace-nowrap ${TONE_BADGE[tone]}`}>{children}</span>;
}

export function Button({ children, kind = "primary", type = "submit", name, value, formAction }: {
  children: ReactNode; kind?: "primary" | "secondary" | "danger"; type?: "submit" | "button"; name?: string; value?: string;
  formAction?: (fd: FormData) => void | Promise<void>;
}) {
  const cls = kind === "primary" ? "bg-accent text-accent-ink hover:opacity-90" : kind === "danger" ? "bg-bad text-white hover:opacity-90" : "border border-rule bg-surface hover:bg-wash";
  return (
    <button type={type} name={name} value={value} formAction={formAction} className={`rounded-md px-3 py-1.5 text-sm font-medium ${cls}`}>
      {children}
    </button>
  );
}

export function LinkButton({ href, children, kind = "secondary" }: { href: string; children: ReactNode; kind?: "primary" | "secondary" }) {
  const cls = kind === "primary" ? "bg-accent text-accent-ink" : "border border-rule bg-surface hover:bg-wash";
  return <Link href={href} className={`inline-block rounded-md px-3 py-1.5 text-sm font-medium ${cls}`}>{children}</Link>;
}

export function Field({ label, children, hint, className = "" }: { label: string; children: ReactNode; hint?: string; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-xs font-medium text-ink-2">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-2">{hint}</span>}
    </label>
  );
}

export function Grid({ children, cols = 3 }: { children: ReactNode; cols?: 2 | 3 | 4 }) {
  const c = cols === 2 ? "md:grid-cols-2" : cols === 4 ? "md:grid-cols-4" : "md:grid-cols-3";
  return <div className={`grid grid-cols-1 gap-3 ${c}`}>{children}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-ink-2">{children}</p>;
}

export function Flash({ msg, err }: { msg?: string; err?: string }) {
  if (!msg && !err) return null;
  return (
    <div role="status" className={`mb-4 rounded-md px-4 py-2 ${err ? "bg-bad-wash text-bad" : "bg-good-wash text-good"}`}>
      {err ?? msg}
    </div>
  );
}

export function Bar({ value, max = 100 }: { value: number; max?: number }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div className="h-2 w-full rounded bg-wash" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-2 rounded bg-accent" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Tabs({ items, active }: { items: { href: string; label: string; key: string }[]; active: string }) {
  return (
    <nav className="no-print mb-4 flex flex-wrap gap-1 border-b border-rule">
      {items.map((i) => (
        <Link key={i.key} href={i.href}
          className={`-mb-px border-b-2 px-3 py-2 text-sm ${i.key === active ? "border-accent font-semibold text-accent" : "border-transparent text-ink-2 hover:text-ink"}`}>
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
