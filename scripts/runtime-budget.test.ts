import { expect, test } from "bun:test";
import { join } from "node:path";

test("runtime budget command rejects malformed input before opening a database", async () => {
  const root = new URL("../", import.meta.url).pathname;
  const marker = "runtime-budget-marker-should-stay-private";
  const child = Bun.spawn([process.execPath, join(root, "scripts/runtime-budget.ts")], {
    cwd: root,
    stdin: new Blob([
      JSON.stringify({
        operation: "install",
        merchantId: "5d0b9c2e-3f4a-4b6c-8d7e-1a2b3c4d5e6f",
        ceilingMicroUsd: 0,
        nonTokenReserveMicroUsd: 0,
        maxCalls: 1,
        reason: marker,
      }),
    ]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(code).toBe(1);
  expect(out).toBe("");
  expect(err).toBe(`${JSON.stringify({ status: "failed" })}\n`);
  expect(err).not.toContain(marker);
});
