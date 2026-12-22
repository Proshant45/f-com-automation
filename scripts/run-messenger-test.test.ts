import { expect, test } from "bun:test";

test("controlled Messenger command requires credit opt-in before config, database or key access", async () => {
  const process = Bun.spawn(
    [
      Bun.which("bun") ?? "bun",
      "scripts/run-messenger-test.ts",
      "--config",
      "/missing/private-config.json",
    ],
    {
      cwd: new URL("..", import.meta.url).pathname,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...Bun.env,
        META_API_KEY: "synthetic-must-not-use",
        DATABASE_URL: "postgresql://invalid.invalid/not-used",
      },
    },
  );
  const [code, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  expect(code).toBe(2);
  expect(stdout).toBe("");
  expect(stderr).toContain("--allow-credit-use");
  expect(stderr).not.toContain("synthetic-must-not-use");
  expect(stderr).not.toContain("private-config");
});
