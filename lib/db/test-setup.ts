import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import path from "node:path";
import { onTestFinished } from "vitest";
import * as schema from "./schema";

/**
 * A fresh in-process Postgres (pglite) with the project's migrations applied.
 * Every call is a fully isolated database, closed when the test that made it
 * ends: an open pglite keeps its memory until the test file's worker exits.
 */
export async function createTestDb() {
  const client = new PGlite();
  onTestFinished(() => client.close());
  const db = drizzle(client, { schema });
  await migrate(db, {
    migrationsFolder: path.join(process.cwd(), "drizzle"),
  });
  return { db, client };
}

export type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];
