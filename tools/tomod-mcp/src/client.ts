import { openAsBlob } from "node:fs";
import { basename } from "node:path";
import { config } from "./config.js";
import { CookieJar } from "./cookies.js";
import { SessionRequiredError, TomodApiError, type ApiErrorBody } from "./errors.js";

export interface SessionUser {
  userId: number;
  nickname?: string | null;
  identity?: string | null;
  [key: string]: unknown;
}

export interface SessionPayload {
  user: SessionUser;
  requestToken: string;
}

export interface UploadOptions {
  metadata: Record<string, unknown>;
  zipPath?: string;
  screenshotPaths?: string[];
  screenshotField: "screenshots" | "newScreenshots";
}

interface RequestOptions {
  method?: string;
  body?: RequestInit["body"];
  headers?: Record<string, string>;
  withToken?: boolean;
  timeoutMs?: number;
}

export class TomodClient {
  readonly jar = new CookieJar();
  private token: string | null = null;
  private currentUser: SessionUser | null = null;
  private loginPromise: Promise<void> | null = null;
  private suppressed = false;

  constructor(readonly baseUrl: string = config.baseUrl) {
    if (config.cookie) this.jar.setFromCookieHeader(config.cookie);
    if (config.requestToken) this.token = config.requestToken;
  }

  get requestToken(): string | null {
    return this.token;
  }

  get user(): SessionUser | null {
    return this.currentUser;
  }

  get hasSession(): boolean {
    return this.token !== null;
  }

  get credentialsConfigured(): boolean {
    return config.account !== "" && config.password !== "";
  }

  get autoLoginSuppressed(): boolean {
    return this.suppressed;
  }

  /**
   * Ensures a session is available. If no session exists and TOMOD_ACCOUNT /
   * TOMOD_PASSWORD are configured, performs a lazy login (once).
   */
  async ensureSession(): Promise<void> {
    if (this.token !== null) return;
    if (this.suppressed) {
      throw new SessionRequiredError("已显式登出，自动登录已禁用。请调用 tomod_login，或重启 MCP 服务。");
    }
    if (!config.autoLogin || !this.credentialsConfigured) {
      throw new SessionRequiredError();
    }

    if (this.loginPromise === null) {
      this.loginPromise = this.login(config.account, config.password)
        .then(() => undefined)
        .finally(() => {
          this.loginPromise = null;
        });
    }
    await this.loginPromise;
  }

  private requireToken(): string {
    if (this.token === null) throw new SessionRequiredError();
    return this.token;
  }

  requireSession(): void {
    if (!this.hasSession) throw new SessionRequiredError();
  }

  clearSession(): void {
    this.jar.clear();
    this.token = null;
    this.currentUser = null;
  }

  private applySession(payload: SessionPayload): void {
    if (!payload || typeof payload !== "object" || typeof payload.requestToken !== "string" || !payload.user) {
      throw new Error("登录响应格式异常：缺少 user 或 requestToken");
    }
    this.token = payload.requestToken;
    this.currentUser = payload.user;
    this.suppressed = false;
  }

  async login(account: string, password: string): Promise<SessionPayload> {
    const payload = await this.request<SessionPayload>("/api/v1/web/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account, password }),
    });
    this.applySession(payload);
    return payload;
  }

  /** Returns null when the current cookie session is not valid. */
  async loadSession(): Promise<SessionPayload | null> {
    try {
      const payload = await this.request<SessionPayload>("/api/v1/web/sessions/current");
      this.applySession(payload);
      return payload;
    } catch (error) {
      if (
        error instanceof TomodApiError &&
        (error.status === 401 || error.code === "invalidSession" || error.code === "authenticationRequired")
      ) {
        this.clearSession();
        return null;
      }
      throw error;
    }
  }

  async logout(): Promise<void> {
    try {
      if (this.token !== null) {
        await this.request<unknown>("/api/v1/web/sessions/current", { method: "DELETE", withToken: true });
      }
    } finally {
      // Even if the server rejects the request, drop local credentials.
      this.clearSession();
      // Explicit logout disables auto-login until an explicit login or restart.
      this.suppressed = true;
    }
  }

  async get<T>(path: string): Promise<T> {
    return this.request<T>(path);
  }

  async postJson<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      withToken: true,
    });
  }

  async upload<T>(path: string, options: UploadOptions): Promise<T> {
    this.requireSession();

    const form = new FormData();
    form.append("metadata", JSON.stringify(options.metadata));

    if (options.zipPath) {
      const blob = await openAsBlob(options.zipPath);
      form.append("modFile", blob, basename(options.zipPath));
    }

    for (const screenshotPath of options.screenshotPaths ?? []) {
      const blob = await openAsBlob(screenshotPath);
      form.append(options.screenshotField, blob, basename(screenshotPath));
    }

    // Never set Content-Type manually: fetch adds the multipart boundary.
    return this.request<T>(path, {
      method: "POST",
      body: form,
      withToken: true,
      timeoutMs: config.uploadTimeoutMs,
    });
  }

  private async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const url = path.startsWith("http") ? path : `${this.baseUrl}${path}`;
    const headers = new Headers(options.headers);
    headers.set("Accept", "application/json");
    // The site is same-origin; its API may reject requests without browser-like origin headers.
    const origin = new URL(url).origin;
    headers.set("Origin", origin);
    headers.set("Referer", `${origin}/`);

    const cookie = this.jar.header();
    if (cookie) headers.set("Cookie", cookie);
    if (options.withToken) headers.set("X-Request-Token", this.requireToken());

    let response: Response;
    try {
      response = await fetch(url, {
        method: options.method ?? "GET",
        headers,
        body: options.body,
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? config.timeoutMs),
      });
    } catch (error) {
      throw new Error(describeNetworkError(error, options.timeoutMs ?? config.timeoutMs));
    }

    this.jar.setFromResponse(response);

    const text = await response.text();
    let body: { success?: boolean; data?: unknown } & ApiErrorBody = {};
    if (text.trim() !== "") {
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}：${text.slice(0, 300)}`);
        }
        throw new Error("响应不是合法 JSON");
      }
    }

    if (body.success === false) {
      throw new TomodApiError(response.status, body, path);
    }
    if (!response.ok) {
      throw new TomodApiError(
        response.status,
        body.success === undefined ? { success: false, errorCode: `http_${response.status}` } : body,
        path,
      );
    }
    if (body.success !== true) {
      throw new Error("响应格式异常：缺少 success 字段");
    }

    return body.data as T;
  }
}

function describeNetworkError(error: unknown, timeoutMs: number): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return `请求超时（${Math.round(timeoutMs / 1000)} 秒）`;
    }
    const cause = (error as Error & { cause?: unknown }).cause;
    const detail = cause instanceof Error ? `：${cause.message}` : "";
    return `网络请求失败：${error.message}${detail}`;
  }
  return `网络请求失败：${String(error)}`;
}
