import { isIP } from "node:net";

const maximumTrustedProxies = 4;
const invalidProxies = "Invalid configuration: TRUSTED_PROXIES. See .env.example.";

function canonicalIpv4(value: string) {
  if (isIP(value) !== 4) return null;
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const octets: string[] = [];
  for (const part of parts) {
    if (!/^[0-9]{1,3}$/.test(part) || (part.length > 1 && part.startsWith("0"))) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    octets.push(String(octet));
  }
  return octets.join(".");
}

/** Exact IP, with IPv4-mapped IPv6 reduced to IPv4. Ranges and host names are rejected. */
export function canonicalIp(value: string) {
  const trimmed = value.trim();
  if (trimmed.includes("/") || trimmed.includes("%")) return null;
  const mapped = trimmed.toLowerCase().startsWith("::ffff:") ? trimmed.slice(7) : null;
  if (mapped !== null) return canonicalIpv4(mapped);
  if (isIP(trimmed) === 4) return canonicalIpv4(trimmed);
  if (isIP(trimmed) === 6) return trimmed.toLowerCase();
  return null;
}

function rejectProxies(): never {
  throw new Error(invalidProxies);
}

/**
 * Addresses of reverse proxies allowed to supply X-Forwarded-For.
 * Empty means forwarded headers are ignored. Only exact addresses are accepted.
 */
export function parseTrustedProxies(value: string | undefined): readonly string[] {
  if (value === undefined || value.trim() === "") return [];
  const parts = value.split(",").map((part) => part.trim());
  if (parts.length > maximumTrustedProxies || parts.some((part) => part === "")) rejectProxies();
  const addresses = parts.map((part) => {
    const address = canonicalIp(part);
    if (!address || address === "0.0.0.0" || address === "::") rejectProxies();
    return address;
  });
  if (new Set(addresses).size !== addresses.length) rejectProxies();
  return addresses;
}

/**
 * Client address for rate limiting. The socket address is authoritative until
 * it is one of the configured proxies. The header is then read from the right,
 * and the first hop that is not itself a configured proxy is the client.
 * An invalid hop stops the walk so it cannot select an address further left.
 */
export function clientAddress(
  socketAddress: string,
  forwardedFor: string | readonly string[] | undefined,
  trustedProxies: readonly string[],
) {
  const socket = canonicalIp(socketAddress);
  if (!socket || trustedProxies.length === 0 || !trustedProxies.includes(socket))
    return socket ?? socketAddress;
  const combined =
    typeof forwardedFor === "string"
      ? forwardedFor
      : forwardedFor === undefined
        ? ""
        : forwardedFor.join(",");
  const hops = combined.split(",");
  let chosen = socket;
  for (let index = hops.length - 1; index >= 0; index -= 1) {
    const hop = canonicalIp(hops[index] ?? "");
    if (!hop) return chosen;
    chosen = hop;
    if (!trustedProxies.includes(hop)) return chosen;
  }
  return chosen;
}
