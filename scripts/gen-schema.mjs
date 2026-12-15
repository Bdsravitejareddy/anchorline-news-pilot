// Copies db/schema.sql into src/lib/schema-sql.ts so the app can create its own tables on first use.
// Runs automatically before every build (npm "prebuild"), so db/schema.sql stays the single source of truth.
import { readFileSync, writeFileSync } from "node:fs";
const sql = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
writeFileSync(
  new URL("../src/lib/schema-sql.ts", import.meta.url),
  "// GENERATED from db/schema.sql by scripts/gen-schema.mjs — edit db/schema.sql instead.\n" +
    `export const SCHEMA_SQL = ${JSON.stringify(sql)};\n`
);
console.log("src/lib/schema-sql.ts generated");
