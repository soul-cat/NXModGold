import { loadEnvFile } from "./env.js";

loadEnvFile();

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export const config = {
  baseUrl: (process.env.TOMOD_BASE_URL ?? "https://tomod.cn").replace(/\/+$/, ""),
  /** Normal read/write request timeout. */
  timeoutMs: intFromEnv("TOMOD_TIMEOUT_MS", 30_000),
  /** Multipart upload timeout (large mod zips can take a long time). */
  uploadTimeoutMs: intFromEnv("TOMOD_UPLOAD_TIMEOUT_MS", 30 * 60_000),
  /** Optional pre-injected session cookie, e.g. "name=value; other=value". */
  cookie: process.env.TOMOD_COOKIE?.trim() ?? "",
  /** Optional pre-injected request token (must match the cookie session). */
  requestToken: process.env.TOMOD_REQUEST_TOKEN?.trim() ?? "",
  /** Optional credentials for lazy auto-login. */
  account: process.env.TOMOD_ACCOUNT?.trim() ?? "",
  password: process.env.TOMOD_PASSWORD ?? "",
  /** Set TOMOD_AUTO_LOGIN=0 to disable lazy auto-login. */
  autoLogin: (process.env.TOMOD_AUTO_LOGIN ?? "1") !== "0",
};
