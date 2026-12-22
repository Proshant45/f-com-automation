import { SourceTextModule } from "node:vm";

/** Link the JavaScript Vite actually serves; production bundling cannot detect stale dev modules. */
export async function checkWebModules(origin: string, readSource: (url: URL) => Promise<string>) {
  const modules = new Map<string, Promise<SourceTextModule>>();
  async function load(url: URL): Promise<SourceTextModule> {
    if (url.origin !== origin) throw new Error("Unexpected external development module");
    const existing = modules.get(url.href);
    if (existing) return existing;
    if (modules.size >= 100) throw new Error("Development module graph exceeds its limit");
    const pending = readSource(url).then(
      (source) => new SourceTextModule(source, { identifier: url.href }),
    );
    modules.set(url.href, pending);
    return pending;
  }
  const main = await load(new URL("/src/main.tsx", origin));
  await main.link((specifier, referencing) => load(new URL(specifier, referencing.identifier)));
  return { modules: modules.size };
}
