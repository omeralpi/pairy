import type { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

import { createTestDb } from "./test-setup";

// An open pglite keeps a few hundred MB. Left open, one file with many tests
// outgrew the CI runner's memory and the runner was shut down mid-run.
let earlier: PGlite | undefined;

it("gives the test an open database", async () => {
  ({ client: earlier } = await createTestDb());
  expect(earlier.closed).toBe(false);
});

it("has closed the database once the test that made it ended", () => {
  expect(earlier?.closed).toBe(true);
});
