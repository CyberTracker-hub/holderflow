/**
 * Local development database without Docker: a real PostgreSQL (embedded-postgres)
 * that keeps its data in ./data/postgres. Prefer `docker compose up postgres redis`
 * where Docker is available.
 *
 *   pnpm --filter @holderflow/testing run dev-db
 */
import { applyMigrations } from "@holderflow/database/migrations";
import EmbeddedPostgres from "embedded-postgres";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const port = Number(process.env.DEV_DB_PORT ?? 54329);
const databaseDir = resolve(process.env.DEV_DB_DIR ?? "../../data/postgres");
const fresh = !existsSync(resolve(databaseDir, "PG_VERSION"));
mkdirSync(databaseDir, { recursive: true });

const server = new EmbeddedPostgres({ databaseDir, user: "holderflow", password: "holderflow", port, persistent: true, createPostgresUser: process.getuid?.() === 0, onLog: () => {}, onError: (e) => console.error(String(e)) });
if (fresh) await server.initialise();
await server.start();
if (fresh) await server.createDatabase("holderflow");

const url = `postgresql://holderflow:holderflow@127.0.0.1:${port}/holderflow`;
const applied = await applyMigrations(url);
console.log(`PostgreSQL ready: ${url}`);
console.log(applied.length ? `Applied migrations: ${applied.join(", ")}` : "Schema is up to date.");

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void server.stop().then(() => process.exit(0)));
