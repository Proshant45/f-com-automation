import { errorDiagnostics } from "@fcom/config";

export class CatalogCommandError extends Error {
  constructor(
    readonly details: ReturnType<typeof errorDiagnostics> & {
      command: string;
      kind: "exit" | "spawn";
      exitCode: number | null;
    },
  ) {
    super("Catalog sandbox command failed");
  }
}

export async function runCatalogSandboxCommand(label: string, args: string[], input?: string) {
  if (!/^[a-z0-9_-]{1,64}$/.test(label)) throw new Error("Invalid catalog command label");
  const child = (() => {
    try {
      return Bun.spawn(args, {
        stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
        stdout: "pipe",
        stderr: "pipe",
        timeout: 120000,
      });
    } catch (error) {
      throw new CatalogCommandError({
        command: label,
        kind: "spawn",
        exitCode: null,
        ...errorDiagnostics(error),
      });
    }
  })();
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (exit !== 0) {
    // Extract only a code, then apply the existing allowlist. Raw SQL, driver
    // messages and fixture output can contain credentials and never escape.
    const code = stderr.match(/\b(?:SQLSTATE\s+|(?:ERROR|FATAL):\s+)([0-9A-Z]{5})\b/)?.[1];
    const classified = Object.assign(new Error("Catalog command classification"), { code });
    throw new CatalogCommandError({
      command: label,
      kind: "exit",
      exitCode: exit,
      ...errorDiagnostics(classified),
    });
  }
  return stdout.trim();
}
