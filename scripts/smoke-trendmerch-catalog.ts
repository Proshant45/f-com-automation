import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTrendMerchCatalog } from "@fcom/agent/catalog";
import { catalogSearchSchema, productSchema } from "@fcom/agent/response";
import { errorDiagnostics } from "@fcom/config";
import { CatalogCommandError, runCatalogSandboxCommand } from "./catalog-sandbox-command.ts";

// Explicit manual acceptance: builds a separate checkout read-only and operates
// only on disposable synthetic databases. It never loads that checkout's .env.
const source = resolve(process.env.TRENDMERCH_SOURCE_DIR ?? "../trendmerch-api");
const runId = randomUUID().replaceAll("-", "");
const network = `fcom-catalog-${runId}`;
const database = `fcom-catalog-db-${runId}`;
const api = `fcom-catalog-api-${runId}`;
const fixture = `fcom-catalog-fixture-${runId}`;
const databaseName = `trendmerch_e2e_${runId}`;
const image = "postgres:16-alpine";
const directory = await mkdtemp(join(tmpdir(), "fcom-catalog-"));
await chmod(directory, 0o700);
const checks: string[] = [];
let passed = false;
let interrupted = false;
let sourceRevision = "unknown";
let migrationCount = 0;
let stage = "build";
let failure: ReturnType<typeof errorDiagnostics> | CatalogCommandError["details"] | undefined;
await mkdir(resolve(".local"), { recursive: true, mode: 0o700 });
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    interrupted = true;
  });
}

async function command(label: string, args: string[], input?: string) {
  if (interrupted) throw new Error("Catalog sandbox interrupted");
  return runCatalogSandboxCommand(label, args, input);
}
const docker = (args: string[], input?: string) =>
  command(`docker_${args[0]}`, ["docker", "--context", "default", ...args], input);
const sql = (query: string) =>
  docker(
    [
      "exec",
      "-i",
      database,
      "psql",
      "-XAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-v",
      "VERBOSITY=verbose",
      "-U",
      "e2e",
      "-d",
      databaseName,
    ],
    query,
  );
async function privateFile(name: string, value: string) {
  const path = join(directory, name);
  await writeFile(path, value, { mode: 0o600 });
  return path;
}
async function waitFor(check: () => Promise<unknown>) {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (interrupted) throw new Error("Catalog sandbox interrupted");
    try {
      await check();
      return;
    } catch {
      await Bun.sleep(250);
    }
  }
  throw new Error("Catalog sandbox readiness failed");
}

try {
  sourceRevision = await command("source_revision", ["git", "-C", source, "rev-parse", "HEAD"]);
  console.info("Building the isolated TrendMerch API and guarded fixture command.");
  for (const target of ["api", "e2e-fixture"]) {
    await command(`build_${target}`, [
      "env",
      `GOCACHE=${join(tmpdir(), "fcom-pilot-go-cache")}`,
      "CGO_ENABLED=0",
      "GOPROXY=off",
      "GOSUMDB=off",
      "go",
      "-C",
      source,
      "build",
      "-mod=readonly",
      "-o",
      join(directory, target),
      `./cmd/${target}`,
    ]);
    await chmod(join(directory, target), 0o700);
  }
  await docker(["image", "inspect", image, "--format", "{{.Id}}"]);
  stage = "database_setup";
  await docker(["network", "create", network]);
  const password = randomBytes(24).toString("hex");
  const databaseEnv = await privateFile(
    "database.env",
    `POSTGRES_DB=${databaseName}\nPOSTGRES_USER=e2e\nPOSTGRES_PASSWORD=${password}\n`,
  );
  await docker([
    "run",
    "-d",
    "--name",
    database,
    "--network",
    network,
    "--env-file",
    databaseEnv,
    image,
  ]);
  await waitFor(() => sql("SELECT 1"));
  const migrations = (await readdir(join(source, "db/migrations")))
    .filter((name) => /^\d+.*\.sql$/.test(name))
    .sort();
  stage = "migrations";
  console.info(`Applying ${migrations.length} migrations in the disposable database.`);
  for (const migration of migrations) {
    const file = await Bun.file(join(source, "db/migrations", migration)).text();
    const up = file.split("-- +goose Up")[1]?.split("-- +goose Down")[0];
    assert(up?.trim(), "Missing migration Up section");
    await sql(`BEGIN;\n${up}\nCOMMIT;`);
    migrationCount++;
  }
  const appEnv = await privateFile(
    "app.env",
    [
      `DATABASE_URL=postgres://e2e:${password}@${database}:5432/${databaseName}?sslmode=disable`,
      `TRENDMERCH_DB_DATABASE=${databaseName}`,
      `REAL_E2E_ALLOW_DATABASE=${databaseName}`,
      `JWT_SECRET=${randomBytes(32).toString("hex")}`,
      "JWT_TTL=1h",
      "APP_ENV=local",
      "PORT=8080",
      "GIN_MODE=release",
      "SMS_OTP_ENABLED=false",
      "PATHAO_ENABLED=false",
      "SENTRY_DSN=",
      "SENTRY_ENABLE_LOGS=false",
      "SENTRY_ENABLE_TRACING=false",
      "SENTRY_ENABLE_METRICS=false",
      "",
    ].join("\n"),
  );
  const mount = `${directory}:/sandbox:ro,Z`;
  stage = "fixtures";
  // Fixture output contains disposable tokens; drain it without logging or retaining it.
  await docker([
    "run",
    "--rm",
    "--name",
    fixture,
    "--network",
    network,
    "--env-file",
    appEnv,
    "-v",
    mount,
    "-w",
    "/sandbox",
    image,
    "/sandbox/e2e-fixture",
  ]);
  await sql(await Bun.file(new URL("./fixtures/trendmerch-catalog.sql", import.meta.url)).text());
  await sql(`INSERT INTO product_sales(id,product_id,sale_price,starts_at,ends_at)
    VALUES ('04000000-0000-0000-0000-000000000010','04000000-0000-0000-0000-000000000001',45000,now()-interval '1 hour',now()+interval '1 day');
    UPDATE inventory_balances SET reserved_quantity=2 WHERE variant_id='04000000-0000-0000-0000-000000000007';`);
  stage = "api_start";
  await docker([
    "run",
    "-d",
    "--name",
    api,
    "--network",
    network,
    "--env-file",
    appEnv,
    "-p",
    "127.0.0.1::8080",
    "-v",
    mount,
    "-w",
    "/sandbox",
    image,
    "/sandbox/api",
  ]);
  const binding = await docker(["port", api, "8080/tcp"]);
  assert(/^127\.0\.0\.1:\d+$/.test(binding), "API must be loopback-only");
  const baseUrl = `http://${binding}`;
  await waitFor(async () => {
    const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) });
    assert(response.ok);
  });
  const catalog = createTrendMerchCatalog({ baseUrl, categorySlug: "e2e-category" });
  stage = "catalog_reads";
  const options = () => ({ signal: AbortSignal.timeout(10000) });
  const matches = catalogSearchSchema.parse(await catalog.search("Fcom Synthetic Tee", options()));
  assert.deepEqual(matches, [{ id: "fcom-synthetic-tee", name: "Fcom Synthetic Tee" }]);
  checks.push("Real HTTP search preserves slug identity and category/ready-stock filters");
  const detail = productSchema.parse(await catalog.getProduct("fcom-synthetic-tee", options()));
  assert.equal(detail.currency, "BDT");
  assert.equal(detail.variants.length, 2);
  const medium = detail.variants.find((variant) => variant.size === "M");
  assert(medium);
  assert.equal(medium.id, "04000000-0000-0000-0000-000000000007");
  assert.equal(medium.color, "Blue");
  assert.equal(medium.priceMinor, 45000);
  assert.equal(medium.availableStock, 8);
  checks.push(
    "Variant identity, size/color axes, sale offer price and unreserved stock map correctly",
  );
  await sql(`UPDATE product_sales SET sale_price=46000 WHERE id='04000000-0000-0000-0000-000000000010';
    UPDATE inventory_balances SET on_hand_quantity=7 WHERE variant_id='04000000-0000-0000-0000-000000000007';`);
  const refreshed = productSchema.parse(await catalog.getProduct("fcom-synthetic-tee", options()));
  const refreshedMedium = refreshed.variants.find((variant) => variant.id === medium.id);
  assert(refreshedMedium);
  assert.equal(refreshedMedium.priceMinor, 46000);
  assert.equal(refreshedMedium.availableStock, 5);
  checks.push("Subsequent reads observe changed authoritative sale price and stock");
  assert.equal(await catalog.getProduct("missing-synthetic-product", options()), null);
  checks.push("Missing product remains not-found rather than zero stock");
  const otherCategory = createTrendMerchCatalog({ baseUrl, categorySlug: "other-category" });
  await assert.rejects(() => otherCategory.getProduct("fcom-synthetic-tee", options()));
  await assert.rejects(() => catalog.getProduct("e2e-ready-stock-tee", options()));
  checks.push("Wrong category and missing variant axes fail closed");
  passed = true;
} catch (error) {
  failure = error instanceof CatalogCommandError ? error.details : errorDiagnostics(error);
  console.error("Catalog sandbox acceptance failed; no production services or data were used.");
  process.exitCode = 1;
} finally {
  // Cleanup must run even after SIGINT/SIGTERM; each generated name is scoped to this run.
  interrupted = false;
  const failures: string[] = [];
  for (const name of [api, fixture, database]) {
    try {
      const existing = await docker([
        "ps",
        "-a",
        "--filter",
        `name=^/${name}$`,
        "--format",
        "{{.Names}}",
      ]);
      if (existing === name) await docker(["rm", "-fv", name]);
    } catch {
      failures.push(name);
    }
  }
  try {
    const existing = await docker([
      "network",
      "ls",
      "--filter",
      `name=^${network}$`,
      "--format",
      "{{.Name}}",
    ]);
    if (existing === network) await docker(["network", "rm", network]);
  } catch {
    failures.push(network);
  }
  if (failures.length === 0) await rm(directory, { recursive: true, force: true });
  else {
    process.exitCode = 1;
    console.error("Catalog sandbox cleanup incomplete; private runtime files retained.");
  }
  const report = {
    status: passed ? "passed" : "failed",
    sourceRevision,
    migrationCount,
    checks,
    failure: failure ? { stage, ...failure } : undefined,
    cleanup: failures.length ? "incomplete" : "complete",
    productionRequests: 0,
    limitation:
      "Synthetic catalog HTTP acceptance only; no model calls, Messenger sends or order actions.",
  };
  await writeFile(
    resolve(".local/trendmerch-catalog-acceptance.json"),
    JSON.stringify(report, null, 2),
    { mode: 0o600 },
  );
  console.info(JSON.stringify(report));
}
