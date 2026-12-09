import { Pool, type PoolClient, type QueryResultRow } from "pg";

/**
 * One pool per process. Works against a local PostgreSQL (the client's own
 * server, via Docker) and Supabase (through its transaction pooler) alike: no
 * session-level state is used, every multi-statement change runs in tx().
 */
declare global {
  var __hrPool: Pool | undefined;
}

function pool(): Pool {
  if (!globalThis.__hrPool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const local = /localhost|127\.0\.0\.1|@db:|sslmode=disable/.test(url);
    globalThis.__hrPool = new Pool({
      connectionString: url,
      ssl: local ? false : { rejectUnauthorized: false },
      max: Number(process.env.DB_POOL_MAX ?? 10),
    });
  }
  return globalThis.__hrPool;
}

export type Db = Pick<PoolClient, "query">;

export async function q<T extends QueryResultRow = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await pool().query<T>(text, params)).rows;
}

export async function one<T extends QueryResultRow = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T | null> {
  return (await q<T>(text, params))[0] ?? null;
}

export async function tx<R>(fn: (c: PoolClient) => Promise<R>): Promise<R> {
  const c = await pool().connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** DATE columns come back as Date at UTC midnight; this gives YYYY-MM-DD. */
export function ymd(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}
