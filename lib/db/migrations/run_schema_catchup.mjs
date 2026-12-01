import pg from "pg";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL must be set");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const sqlFile = path.join(__dirname, "2026_12_01_schema_catchup.sql");
const sql = fs.readFileSync(sqlFile, "utf8");

try {
  await pool.query(sql);
  console.log("Schema catch-up applied successfully.");
} catch (err) {
  console.error("Schema catch-up failed:", err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
