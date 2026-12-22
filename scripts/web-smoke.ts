import { checkWebModules } from "./web-module-check.ts";

const origin = process.env.APP_ORIGIN ?? "http://localhost:5173";
try {
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  )
    throw new Error("Web module smoke requires an exact local HTTP APP_ORIGIN");
  const signal = AbortSignal.timeout(10000);
  const result = await checkWebModules(origin, async (url) => {
    const response = await fetch(url, {
      signal,
      redirect: "error",
      headers: { accept: "*/*", "sec-fetch-dest": "script" },
    });
    if (!response.ok)
      throw new Error(
        `Development module request failed: HTTP ${response.status}, ${url.pathname}`,
      );
    return response.text();
  });
  console.info(
    `Web module smoke passed: ${result.modules} served modules parsed and linked. Browser rendering is a separate check.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : "Web module smoke failed");
  process.exitCode = 1;
}
