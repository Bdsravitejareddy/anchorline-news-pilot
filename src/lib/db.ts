import { neon } from "@neondatabase/serverless";

let _sql: ReturnType<typeof neon> | null = null;
function client() {
  if (!_sql) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
    _sql = neon(process.env.DATABASE_URL);
  }
  return _sql;
}

/** Parameterised query: q("SELECT * FROM trades WHERE id = $1", [id]) */
export async function q<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await client().query(text, params)) as T[];
}
export async function one<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(text, params);
  return rows[0] ?? null;
}
