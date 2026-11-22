import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedOpenAiRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  bodyText: string;
  bodyJson: unknown;
}

export type OpenAiQueuedResponse =
  | {
      kind: "content";
      content: string;
      model?: string;
    }
  | {
      kind: "json";
      payload: unknown;
      status?: number;
    }
  | {
      kind: "error";
      status: number;
      body: unknown;
    };

export type MockOpenAiHandler = (
  req: RecordedOpenAiRequest,
  res: ServerResponse,
) => Promise<void> | void;

export interface MockOpenAiServer {
  baseUrl: string;
  port: number;
  requests: RecordedOpenAiRequest[];
  enqueueContent(content: string, model?: string): void;
  enqueueJson(payload: unknown, status?: number): void;
  enqueueError(status: number, body: unknown): void;
  setHandler(handler: MockOpenAiHandler | undefined): void;
  clearRequests(): void;
  close(): Promise<void>;
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

export async function startMockOpenAiServer(
  defaultHandler?: MockOpenAiHandler,
): Promise<MockOpenAiServer> {
  const requests: RecordedOpenAiRequest[] = [];
  const queue: OpenAiQueuedResponse[] = [];
  let customHandler: MockOpenAiHandler | undefined = defaultHandler;

  const server = http.createServer(async (req, res) => {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";
    const bodyText = await readRequestBody(req);
    let bodyJson: unknown;
    if (bodyText.length > 0) {
      try {
        bodyJson = JSON.parse(bodyText);
      } catch {
        bodyJson = undefined;
      }
    }

    const recorded: RecordedOpenAiRequest = {
      method,
      url,
      headers: req.headers,
      bodyText,
      bodyJson,
    };
    requests.push(recorded);

    if (customHandler) {
      await customHandler(recorded, res);
      return;
    }

    if (method === "GET" && url.endsWith("/models")) {
      sendJson(res, 200, {
        object: "list",
        data: [{ id: "mock-gpt", object: "model", owned_by: "opendeck-e2e" }],
      });
      return;
    }

    if (method === "POST" && url.endsWith("/chat/completions")) {
      const next = queue.shift();
      if (!next) {
        sendJson(res, 200, {
          id: "chatcmpl-mock-default",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "mock-gpt",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "{\"actionIndex\": 0}",
              },
              finish_reason: "stop",
            },
          ],
        });
        return;
      }

      if (next.kind === "error") {
        sendJson(res, next.status, next.body);
        return;
      }
      if (next.kind === "json") {
        sendJson(res, next.status ?? 200, next.payload);
        return;
      }

      sendJson(res, 200, {
        id: `chatcmpl-mock-${requests.length}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: next.model ?? "mock-gpt",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: next.content,
            },
            finish_reason: "stop",
          },
        ],
      });
      return;
    }

    sendJson(res, 404, { error: { message: `Unhandled mock route: ${method} ${url}` } });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

  return {
    baseUrl,
    port: addr.port,
    requests,
    enqueueContent(content: string, model?: string) {
      queue.push({ kind: "content", content, model });
    },
    enqueueJson(payload: unknown, status = 200) {
      queue.push({ kind: "json", payload, status });
    },
    enqueueError(status: number, body: unknown) {
      queue.push({ kind: "error", status, body });
    },
    setHandler(handler: MockOpenAiHandler | undefined) {
      customHandler = handler;
    },
    clearRequests() {
      requests.length = 0;
    },
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
