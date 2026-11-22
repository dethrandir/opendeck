import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp } from "./helpers.js";

const appsToClose: FastifyInstance[] = [];

afterEach(async () => {
  while (appsToClose.length > 0) {
    const app = appsToClose.pop();
    if (app) await app.close();
  }
});

async function ipFor(
  trustProxy: boolean | string | string[],
  remoteAddress: string,
  forwardedFor: string,
): Promise<string> {
  const app = await createTestApp({ config: { trustProxy } });
  appsToClose.push(app);
  app.get("/__test/ip", async (request) => ({ ip: request.ip }));
  const response = await app.inject({
    method: "GET",
    url: "/__test/ip",
    remoteAddress,
    headers: { "x-forwarded-for": forwardedFor },
  });
  expect(response.statusCode).toBe(200);
  return response.json().ip as string;
}

describe("proxy client identity", () => {
  it("ignores forwarded headers when direct mode is not configured", async () => {
    await expect(
      ipFor(false, "127.0.0.1", "203.0.113.9"),
    ).resolves.toBe("127.0.0.1");
  });

  it("trusts a forwarded client only from the configured proxy address", async () => {
    await expect(
      ipFor("172.30.0.10", "172.30.0.10", "203.0.113.9"),
    ).resolves.toBe("203.0.113.9");
    await expect(
      ipFor("172.30.0.10", "127.0.0.1", "203.0.113.9"),
    ).resolves.toBe("127.0.0.1");
  });
});
