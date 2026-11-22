import { PassThrough } from "node:stream";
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

describe("request log privacy", () => {
  it("logs method, path, status and client without query tokens", async () => {
    const output: string[] = [];
    const stream = new PassThrough();
    stream.on("data", (chunk: Buffer) => output.push(chunk.toString("utf8")));

    const app = await createTestApp({
      config: { trustProxy: "127.0.0.1" },
      options: { logger: { level: "info", stream } },
    });
    appsToClose.push(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/assets/starter-chaos/assets/images/gandalf.svg?token=DUMMY_QUERY_TOKEN_VALUE",
      remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": "203.0.113.42" },
    });
    expect(response.statusCode).toBe(401);

    await new Promise<void>((resolve) => setImmediate(resolve));
    const logs = output.join("");

    expect(logs).toContain('"method":"GET"');
    expect(logs).toContain(
      '"url":"/api/v1/assets/starter-chaos/assets/images/gandalf.svg"',
    );
    expect(logs).toContain('"statusCode":401');
    expect(logs).toContain('"remoteAddress":"203.0.113.42"');
    expect(logs).not.toContain("DUMMY_QUERY_TOKEN_VALUE");
    expect(logs).not.toContain("?token=");
  });
});
