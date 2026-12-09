// Creates the first owner account: ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_NAME.
import { randomBytes, scryptSync } from "node:crypto";
import pg from "pg";
import { sslFor } from "./migrate.mjs";

const { DATABASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME = "Owner" } = process.env;
if (!DATABASE_URL || !ADMIN_EMAIL || !ADMIN_PASSWORD) {
  console.error("Set DATABASE_URL, ADMIN_EMAIL and ADMIN_PASSWORD"); process.exit(1);
}
if (ADMIN_PASSWORD.length < 12) { console.error("ADMIN_PASSWORD must be at least 12 characters"); process.exit(1); }
// Same format as src/lib/auth/password.ts.
const salt = randomBytes(16);
const hash = scryptSync(ADMIN_PASSWORD.normalize("NFKC"), salt, 64, { N: 16384, r: 8, p: 1 });
const stored = `scrypt$16384$8$1$${salt.toString("base64")}$${hash.toString("base64")}`;
const client = new pg.Client({ connectionString: DATABASE_URL, ssl: sslFor(DATABASE_URL) });
await client.connect();
const r = await client.query(
  `INSERT INTO users (email, name, password_hash, role) VALUES (lower($1), $2, $3, 'owner')
   ON CONFLICT (email) DO NOTHING RETURNING id`, [ADMIN_EMAIL, ADMIN_NAME, stored]);
console.log(r.rowCount ? `owner ${ADMIN_EMAIL} created` : `${ADMIN_EMAIL} already exists; nothing changed`);
await client.end();
