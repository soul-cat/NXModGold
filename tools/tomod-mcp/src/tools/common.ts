import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { TomodClient } from "../client.js";
import { ValidationError, formatError } from "../errors.js";
import { inspectScreenshot, inspectZip, type ScreenshotInfo, type ZipInfo } from "../validation.js";

export const modIdSchema = z.number().int().positive();
export const sortBySchema = z.enum(["updatedAt", "likeCount", "dislikeCount", "downloadCount"]);
export const cursorSchema = z.string().min(1).optional();

export function runTool(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  return fn().catch((error: unknown) => ({
    isError: true,
    content: [{ type: "text" as const, text: formatError(error) }],
  }));
}

export function jsonResult(data: unknown, summary?: string): CallToolResult {
  const json = data === undefined ? "null" : JSON.stringify(data, null, 2);
  return {
    content: [{ type: "text", text: summary ? `${summary}\n\n${json}` : json }],
  };
}

export function previewResult(data: unknown, summary?: string): CallToolResult {
  const notice = "dry run：已校验参数与本地文件，未发送任何写请求。确认无误后传 confirm=true 执行。";
  return jsonResult({ dryRun: true, notice, ...(data as Record<string, unknown>) }, summary);
}

export async function requireLoggedIn(client: TomodClient): Promise<void> {
  await client.ensureSession();
}

export function withQuery(path: string, params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, value);
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

export interface UploadFileInfo {
  path: string;
  sizeBytes: number;
}

export interface UploadFilesInfo {
  zip?: UploadFileInfo;
  screenshots: Array<UploadFileInfo & { format: ScreenshotInfo["format"] }>;
}

export async function inspectUploadFiles(
  zipPath: string | undefined,
  screenshotPaths: string[] = [],
): Promise<UploadFilesInfo> {
  let zip: ZipInfo | undefined;
  if (zipPath !== undefined) zip = await inspectZip(zipPath);

  const screenshots: UploadFilesInfo["screenshots"] = [];
  for (const screenshotPath of screenshotPaths) {
    const info = await inspectScreenshot(screenshotPath);
    screenshots.push({ path: screenshotPath, sizeBytes: info.sizeBytes, format: info.format });
  }

  return {
    ...(zip === undefined ? {} : { zip: { path: zipPath!, sizeBytes: zip.sizeBytes } }),
    screenshots,
  };
}

export function validatePositiveInt(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ValidationError(field, "必须是正整数");
  }
  return value;
}

export function maskSecret(value: string): string {
  if (value.length <= 8) return "***";
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}
