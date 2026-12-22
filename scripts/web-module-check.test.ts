import { expect, test } from "bun:test";
import { checkWebModules } from "./web-module-check.ts";

const origin = "http://localhost:5173";
const contracts = "/@fs/workspace/packages/contracts/src/index.ts";
const entry = `import { merchantCreationResultSchema } from '${contracts}'; export const schema = merchantCreationResultSchema;`;

test("development check rejects the exact missing contract export that prevents page startup", async () => {
  await expect(
    checkWebModules(origin, async (url) =>
      url.pathname === "/src/main.tsx" ? entry : "export const merchantAccessSchema = {};",
    ),
  ).rejects.toThrow("merchantCreationResultSchema");
});

test("development check links workspace exports and cyclic refresh imports without running page code", async () => {
  const requested: string[] = [];
  const result = await checkWebModules(origin, async (url) => {
    requested.push(url.pathname);
    return url.pathname === "/src/main.tsx"
      ? `${entry} throw new Error('page evaluation must not run');`
      : `import '/src/main.tsx'; export const merchantCreationResultSchema = {};`;
  });
  expect(result.modules).toBe(2);
  expect(requested).toEqual(["/src/main.tsx", contracts]);
});

test("development check rejects syntax errors, failed module reads and off-origin imports", async () => {
  await expect(checkWebModules(origin, async () => "export const broken = ;")).rejects.toThrow();
  await expect(
    checkWebModules(origin, async () => {
      throw new Error("Module request failed");
    }),
  ).rejects.toThrow("Module request failed");
  let requests = 0;
  await expect(
    checkWebModules(origin, async () => {
      requests++;
      return "import 'https://unexpected.invalid/module.js';";
    }),
  ).rejects.toThrow("Unexpected external development module");
  expect(requests).toBe(1);
});
