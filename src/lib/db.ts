import { neon } from "@neondatabase/serverless";
import { SCHEMA_SQL } from "./schema-sql";

let _sql: ReturnType<typeof neon> | null = null;
function client() {
  if (!_sql) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
    _sql = neon(process.env.DATABASE_URL);
  }
  return _sql;
}

/** Split db/schema.sql into statements, dropping whole-line comments (same rules as scripts/migrate.mjs). */
function statements(text: string): string[] {
  return text
    .split(/;\s*\n/)
    .map(s => s.split("\n").filter(l => !l.trim().startsWith("--")).join("\n").trim())
    .filter(Boolean);
}

/**
 * Creates the tables on first use, so a fresh database works without running the migration by hand.
 * One cheap check per server instance; the full (idempotent) schema runs only when something is missing.
 * The check looks for the newest object in the schema, so later additive changes are applied too.
 */
let _schemaReady: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  if (!_schemaReady) {
    _schemaReady = (async () => {
      const sql = client();
      const [row] = (await sql.query(
        `SELECT to_regclass('public.interventions') IS NOT NULL
            AND EXISTS (SELECT 1 FROM information_schema.columns
                        WHERE table_schema = 'public' AND table_name = 'decisions' AND column_name = 'manual_weight') AS ok`
      )) as { ok: boolean }[];
      if (row?.ok) return;
      for (const stmt of statements(SCHEMA_SQL)) await sql.query(stmt);
      console.log("[db] schema applied");
    })().catch(err => {
      _schemaReady = null; // retry on the next query instead of caching the failure
      throw err;
    });
  }
  return _schemaReady;
}

/** Parameterised query: q("SELECT * FROM trades WHERE id = $1", [id]) */
export async function q<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T[]> {
  await ensureSchema();
  return (await client().query(text, params)) as T[];
}
export async function one<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(text, params);
  return rows[0] ?? null;
}
