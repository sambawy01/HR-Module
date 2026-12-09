// Applies db/migrations/*.sql in name order, once each, inside a transaction per file.
// A file that changed after it was applied stops the run (edit forward, never in place).
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const dir = new URL("../db/migrations/", import.meta.url).pathname;

export async function migrate(connectionString, log = console.log) {
  const client = new pg.Client({ connectionString, ssl: sslFor(connectionString) });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY, sha256 TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const done = new Map((await client.query("SELECT name, sha256 FROM schema_migrations")).rows.map((r) => [r.name, r.sha256]));
    for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      const sql = readFileSync(join(dir, name), "utf8");
      const sha = createHash("sha256").update(sql).digest("hex");
      if (done.has(name)) {
        if (done.get(name) !== sha) throw new Error(`${name} changed after it was applied. Add a new migration instead.`);
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)", [name, sha]);
        await client.query("COMMIT");
        log(`applied ${name}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`${name}: ${err.message}`);
      }
    }
  } finally {
    await client.end();
  }
}

export function sslFor(url) {
  return /localhost|127\.0\.0\.1|sslmode=disable/.test(url) ? false : { rejectUnauthorized: false };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error("DATABASE_URL is not set"); process.exit(1); }
  migrate(url).then(() => console.log("migrations up to date"), (e) => { console.error(e.message); process.exit(1); });
}
