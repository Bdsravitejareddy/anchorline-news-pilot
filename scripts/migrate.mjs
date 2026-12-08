import { neon } from "@neondatabase/serverless";
import { readFileSync } from "node:fs";
const sql = neon(process.env.DATABASE_URL);
const text = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
for (const stmt of text.split(/;\s*\n/).map(s => s.trim()).filter(s => s && !s.startsWith("--") || s.includes("\n"))) {
  const clean = stmt.split("\n").filter(l => !l.trim().startsWith("--")).join("\n").trim();
  if (clean) await sql.query(clean);
}
console.log("schema applied");
