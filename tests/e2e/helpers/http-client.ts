export interface HttpResponse<T = unknown> {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  rawHeaders: Headers;
  setCookies: string[];
  text: string;
  json: T | undefined;
}

export interface HttpClientOptions {
  bearerToken?: string;
  defaultHeaders?: Record<string, string>;
}

export interface HttpRequestOptions {
  headers?: Record<string, string>;
  redirect?: "error" | "follow" | "manual";
  rawBody?: string | Uint8Array;
}

export class HttpClient {
  readonly baseUrl: string;
  private cookies = new Map<string, string>();
  private bearerToken?: string;
  private readonly defaultHeaders: Record<string, string>;

  constructor(baseUrl: string, opts?: HttpClientOptions) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.bearerToken = opts?.bearerToken;
    this.defaultHeaders = { ...(opts?.defaultHeaders ?? {}) };
  }

  setBearerToken(token?: string): void {
    this.bearerToken = token;
  }

  getBearerToken(): string | undefined {
    return this.bearerToken;
  }

  getCookieHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  getCookie(name: string): string | undefined {
    return this.cookies.get(name);
  }

  clearCookies(): void {
    this.cookies.clear();
  }

  private updateCookies(setCookies: string[]): void {
    for (const cookieLine of setCookies) {
      const firstPart = cookieLine.split(";")[0]?.trim();
      if (!firstPart) continue;
      const eqIdx = firstPart.indexOf("=");
      if (eqIdx <= 0) continue;
      const name = firstPart.slice(0, eqIdx).trim();
      const value = firstPart.slice(eqIdx + 1).trim();
      const attrs = cookieLine.toLowerCase();
      if (value === "" || attrs.includes("max-age=0")) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  async request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    opts?: HttpRequestOptions,
  ): Promise<HttpResponse<T>> {
    const url = path.startsWith("http://") || path.startsWith("https://")
      ? path
      : `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;

    const headers = new Headers(this.defaultHeaders);
    const cookieHeader = this.getCookieHeader();
    if (cookieHeader.length > 0) {
      headers.set("cookie", cookieHeader);
    }
    if (this.bearerToken) {
      headers.set("authorization", `Bearer ${this.bearerToken}`);
    }
    if (opts?.headers) {
      for (const [k, v] of Object.entries(opts.headers)) {
        headers.set(k, v);
      }
    }

    let requestBody: string | Uint8Array | undefined;
    if (opts?.rawBody !== undefined) {
      requestBody = opts.rawBody;
    } else if (body !== undefined) {
      if (!headers.has("content-type")) {
        headers.set("content-type", "application/json");
      }
      requestBody = JSON.stringify(body);
    }

    const res = await fetch(url, {
      method,
      headers,
      body: requestBody,
      redirect: opts?.redirect ?? "manual",
    });

    const setCookies = res.headers.getSetCookie();
    this.updateCookies(setCookies);

    const normalizedHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      normalizedHeaders[key.toLowerCase()] = value;
    });

    const text = await res.text();
    let json: T | undefined;
    const contentType = normalizedHeaders["content-type"] ?? "";
    if (
      text.length > 0 &&
      (contentType.includes("application/json") ||
        contentType.includes("application/problem+json") ||
        contentType.includes("+json"))
    ) {
      try {
        json = JSON.parse(text) as T;
      } catch {
        json = undefined;
      }
    }

    return {
      status: res.status,
      ok: res.ok,
      headers: normalizedHeaders,
      rawHeaders: res.headers,
      setCookies,
      text,
      json,
    };
  }

  get<T = unknown>(
    path: string,
    opts?: HttpRequestOptions,
  ): Promise<HttpResponse<T>> {
    return this.request<T>("GET", path, undefined, opts);
  }

  post<T = unknown>(
    path: string,
    body?: unknown,
    opts?: HttpRequestOptions,
  ): Promise<HttpResponse<T>> {
    return this.request<T>("POST", path, body, opts);
  }

  put<T = unknown>(
    path: string,
    body?: unknown,
    opts?: HttpRequestOptions,
  ): Promise<HttpResponse<T>> {
    return this.request<T>("PUT", path, body, opts);
  }

  delete<T = unknown>(
    path: string,
    body?: unknown,
    opts?: HttpRequestOptions,
  ): Promise<HttpResponse<T>> {
    return this.request<T>("DELETE", path, body, opts);
  }
}
