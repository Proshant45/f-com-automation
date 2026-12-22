import { describe, expect, test } from "bun:test";
import { readEnvironment } from "./index.ts";
import { clientAddress, parseTrustedProxies } from "./proxy.ts";

const databaseUrl = "postgresql://fcom:local@127.0.0.1:5432/fcom";

describe("trusted proxy configuration", () => {
  test("ignores forwarded addresses unless exact proxy addresses are configured", () => {
    expect(parseTrustedProxies(undefined)).toEqual([]);
    expect(parseTrustedProxies("  ")).toEqual([]);
    expect(parseTrustedProxies("192.0.2.8, 2001:db8::1")).toEqual(["192.0.2.8", "2001:db8::1"]);
    expect(parseTrustedProxies("::ffff:192.0.2.8")).toEqual(["192.0.2.8"]);
    expect(readEnvironment({ DATABASE_URL: databaseUrl }).trustedProxies).toEqual([]);
    expect(
      readEnvironment({ DATABASE_URL: databaseUrl, TRUSTED_PROXIES: "192.0.2.8" }).trustedProxies,
    ).toEqual(["192.0.2.8"]);
  });

  test("rejects ranges, wildcards, duplicates and unspecified addresses without echoing them", () => {
    const marker = "trusted-proxy-marker-203.0.113.77";
    for (const value of [
      marker,
      "0.0.0.0/0",
      "10.0.0.0/8",
      "192.0.2.8/32",
      "*",
      "1",
      "0.0.0.0",
      "::",
      "192.0.2.8, 192.0.2.8",
      "192.0.2.8, ::ffff:192.0.2.8",
      "127.0.0.01",
      "192.0.2.8,",
      "192.0.2.1, 192.0.2.2, 192.0.2.3, 192.0.2.4, 192.0.2.5",
    ]) {
      expect(() => parseTrustedProxies(value)).toThrow(
        "Invalid configuration: TRUSTED_PROXIES. See .env.example.",
      );
      expect(() => readEnvironment({ DATABASE_URL: databaseUrl, TRUSTED_PROXIES: value })).toThrow(
        "TRUSTED_PROXIES",
      );
      try {
        readEnvironment({ DATABASE_URL: databaseUrl, TRUSTED_PROXIES: value });
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect(error instanceof Error ? error.message : "").not.toContain(marker);
      }
    }
  });
});

describe("client address", () => {
  const proxies = ["192.0.2.8", "192.0.2.9", "2001:db8::1"];

  test("uses the nearest untrusted hop only when the socket is a configured proxy", () => {
    expect(clientAddress("203.0.113.50", "198.51.100.10", [])).toBe("203.0.113.50");
    expect(clientAddress("203.0.113.50", "198.51.100.10", proxies)).toBe("203.0.113.50");
    expect(clientAddress("192.0.2.8", "198.51.100.10", proxies)).toBe("198.51.100.10");
    expect(clientAddress("::ffff:192.0.2.8", "198.51.100.10", proxies)).toBe("198.51.100.10");
    expect(clientAddress("192.0.2.8", "198.51.100.10, 192.0.2.9", proxies)).toBe("198.51.100.10");
    expect(clientAddress("192.0.2.8", ["192.0.2.9", "198.51.100.10"], proxies)).toBe(
      "198.51.100.10",
    );
    // A direct client, or a proxy, cannot select an address to the left of an untrusted hop.
    expect(clientAddress("192.0.2.8", "198.51.100.10, 203.0.113.4", proxies)).toBe("203.0.113.4");
    expect(clientAddress("192.0.2.8", "198.51.100.10, nope", proxies)).toBe("192.0.2.8");
    expect(clientAddress("192.0.2.8", "192.0.2.9", proxies)).toBe("192.0.2.9");
    expect(clientAddress("2001:DB8::1", "2001:db8::10", ["2001:db8::1"])).toBe("2001:db8::10");
  });
});
