import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { createDb, type Db } from "./index";
import { applyMigrations } from "./migrations";

export interface TestDatabase {
  url: string;
  db: Db;
  /** Empties every table (TRUNCATE bypasses the append-only row triggers). Test-only. */
  reset(): Promise<void>;
  stop(): Promise<void>;
}

async function truncateAll(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_hf_migrations'");
    if (rows.length) await client.query(`TRUNCATE ${rows.map((r: { tablename: string }) => `"${r.tablename}"`).join(", ")} CASCADE`);
  } finally {
    await client.end();
  }
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });

/**
 * Starts a real, throwaway PostgreSQL server (embedded-postgres), applies all
 * migrations and returns a connected Prisma client. Test-only.
 * Set TEST_DATABASE_URL to use an existing server (e.g. the CI service container).
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const external = process.env.TEST_DATABASE_URL;
  if (external) {
    await applyMigrations(external);
    const db = createDb(external, { max: 20 });
    return { url: external, db, reset: () => truncateAll(external), stop: () => db.$disconnect() };
  }

  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const databaseDir = mkdtempSync(join(tmpdir(), "hf-pg-"));
  const port = await freePort();
  const server = new EmbeddedPostgres({
    databaseDir,
    user: "postgres",
    password: "postgres",
    port,
    persistent: false,
    // PostgreSQL refuses to run as root; containers and CI often are.
    createPostgresUser: process.getuid?.() === 0,
    onLog: () => {},
    onError: () => {},
  });
  await server.initialise();
  await server.start();
  await server.createDatabase("holderflow_test");
  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/holderflow_test`;
  await applyMigrations(url);
  const db = createDb(url, { max: 20 });
  return {
    url,
    db,
    reset: () => truncateAll(url),
    stop: async () => {
      await db.$disconnect();
      await server.stop();
      rmSync(databaseDir, { recursive: true, force: true });
    },
  };
}
