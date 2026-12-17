import { neon } from "@neondatabase/serverless";
import { SCHEMA_SQL } from "./schema-sql";

type Client = { query: (text: string, params?: unknown[]) => Promise<unknown> };
let _sql: Client | null = null;
function client(): Client {
  if (!_sql) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
    if (process.env.DB_DRIVER === "pg") {
      // Test harness only (scripts/sim): a plain local Postgres instead of Neon's HTTP driver.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { Pool } = require("pg") as typeof import("pg");
      const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
      _sql = { query: async (text, params = []) => (await pool.query(text, params as unknown[])).rows };
    } else {
      _sql = neon(process.env.DATABASE_URL) as unknown as Client;
    }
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
        `SELECT to_regclass('public.interventions') IS NOT NULL AND to_regclass('public.incidents') IS NOT NULL
            AND EXISTS (SELECT 1 FROM information_schema.columns
                        WHERE table_schema = 'public' AND table_name = 'decisions' AND column_name = 'manual_weight')
            AND EXISTS (SELECT 1 FROM information_schema.columns
                        WHERE table_schema = 'public' AND table_name = 'trades' AND column_name = 'horizon_days')
            AND EXISTS (SELECT 1 FROM information_schema.columns
                        WHERE table_schema = 'public' AND table_name = 'sources' AND column_name = 'trust_scale')
            AND EXISTS (SELECT 1 FROM information_schema.columns
                        WHERE table_schema = 'public' AND table_name = 'rules' AND column_name = 'limits_rev')
            AND EXISTS (SELECT 1 FROM information_schema.columns
                        WHERE table_schema = 'public' AND table_name = 'sources' AND column_name = 'status')
            AND EXISTS (SELECT 1 FROM information_schema.columns
                        WHERE table_schema = 'public' AND table_name = 'rules' AND column_name = 'score_rev')
            AND to_regclass('public.source_trials') IS NOT NULL
            AND to_regclass('public.pending_rule_changes') IS NOT NULL
            AND to_regclass('public.family_withdrawals') IS NOT NULL AS ok`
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
