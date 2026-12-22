import type { IncomingMessage } from "node:http";

export function localOriginRedirect(
  appOrigin: string | undefined,
  request: Pick<IncomingMessage, "method" | "url" | "headers">,
): string | undefined {
  if (
    !appOrigin ||
    !URL.canParse(appOrigin) ||
    !["GET", "HEAD"].includes(request.method ?? "") ||
    !request.headers.accept?.includes("text/html")
  )
    return undefined;

  const configured = new URL(appOrigin);
  const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];
  if (
    configured.protocol !== "http:" ||
    configured.origin !== appOrigin ||
    !loopbackHosts.includes(configured.hostname) ||
    !request.headers.host ||
    !URL.canParse(`http://${request.headers.host}`)
  )
    return undefined;

  const supplied = new URL(`http://${request.headers.host}`);
  if (
    !loopbackHosts.includes(supplied.hostname) ||
    supplied.port !== configured.port ||
    supplied.origin === configured.origin
  )
    return undefined;

  const path = request.url ?? "/";
  if (!path.startsWith("/") || !URL.canParse(path, configured)) return undefined;
  const target = new URL(path, configured);
  return target.origin === configured.origin ? target.href : undefined;
}
