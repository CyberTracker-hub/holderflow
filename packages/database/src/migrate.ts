/**
 * Applies pending SQL migrations to DATABASE_URL and exits.
 *
 *   pnpm db:deploy
 *
 * This is the same runner the test suite uses against a real PostgreSQL. It takes an
 * advisory lock, so several instances starting at once cannot apply a migration twice.
 */
import { applyMigrations, listMigrations } from "./migrations";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
try {
  const applied = await applyMigrations(url);
  console.log(applied.length ? `Applied ${applied.length} migration(s): ${applied.join(", ")}` : `Schema is up to date (${listMigrations().length} migrations).`);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
