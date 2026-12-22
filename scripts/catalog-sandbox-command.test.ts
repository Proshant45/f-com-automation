import { expect, test } from "bun:test";
import { CatalogCommandError, runCatalogSandboxCommand } from "./catalog-sandbox-command.ts";

test("catalog commands retain successful output without logging it", async () => {
  expect(
    await runCatalogSandboxCommand("fixture", [
      process.execPath,
      "-e",
      'console.log("synthetic fixture output")',
    ]),
  ).toBe("synthetic fixture output");
});

test.each([true, false])(
  "failed catalog commands keep safe diagnostics only: SQL=%s",
  async (sql) => {
    const secret = "synthetic-private-database-password";
    let failure: unknown;
    try {
      await runCatalogSandboxCommand(sql ? "docker_exec" : "build_api", [
        process.execPath,
        "-e",
        `console.error(${JSON.stringify(`${sql ? "ERROR: 42P01: " : "compiler error: "}postgresql://user:${secret}@database/test`)}); process.exit(7);`,
      ]);
    } catch (error) {
      failure = error;
    }
    if (!(failure instanceof CatalogCommandError)) throw new Error("Missing safe command failure");
    expect(failure.details).toMatchObject({
      command: sql ? "docker_exec" : "build_api",
      kind: "exit",
      exitCode: 7,
      failureCategory: sql ? "database_schema" : "unexpected_error",
    });
    expect(failure.details.failureCode).toBe(sql ? "42P01" : undefined);
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(JSON.stringify(failure)).not.toContain("postgresql://");
  },
);

test("catalog spawn failures retain the operation without exposing raw errors", async () => {
  await expect(
    runCatalogSandboxCommand("build_api", ["/fcom-nonexistent-test-command"]),
  ).rejects.toMatchObject({ details: { command: "build_api", kind: "spawn", exitCode: null } });
});
