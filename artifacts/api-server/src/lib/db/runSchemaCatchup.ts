import { pool } from "@workspace/db";
import { logger } from "../logger";
import catchupSql from "../../../../../lib/db/migrations/2026_12_01_schema_catchup.sql";

/**
 * Optional, idempotent schema catch-up applied once at boot.
 *
 * Older databases miss columns/tables added by later features (for example
 * `chat_attachments.kind`), which surfaces as 500s such as
 * "Attachment upload failed". Running the additive migration from the server
 * lets a deploy repair the schema without shell access to the database.
 *
 * Enabled only when `RUN_SCHEMA_CATCHUP=1`. Failures are logged and the server
 * still starts, so a transient DB issue cannot keep the app offline.
 */
export async function runSchemaCatchupIfEnabled(): Promise<void> {
  if (process.env.RUN_SCHEMA_CATCHUP !== "1") return;

  try {
    await pool.query(catchupSql);
    logger.info("Schema catch-up applied (RUN_SCHEMA_CATCHUP=1)");
  } catch (err) {
    logger.error({ err }, "Schema catch-up failed; continuing to start the server");
  }
}
