import { open, stat } from "node:fs/promises";
import * as yauzl from "yauzl";
import { ValidationError } from "./errors.js";

export const LIMITS = {
  zipMaxBytes: 4_187_593_113,
  screenshotMaxBytes: 10 * 1024 * 1024,
  maxScreenshots: 2,
  modName: 64,
  description: 2000,
  authorName: 64,
  authorLink: 2048,
  gameName: 256,
  gameVersion: 32,
  requestReason: 200,
  updateContent: 100,
} as const;

const TID_PATTERN = /^[0-9A-F]{16}$/;
const TITLE_ID_PATTERN = /^0100[0-9A-F]{12}$/;
const GAME_VERSION_PATTERN = /^[A-Za-z0-9.-]+$/;
const REVIEW_TOKEN_PATTERN = /^[0-9a-f]{64}$/;

const ZIP_FEATURE_SEGMENTS = new Set(["romfs", "exefs", "cheats", "exefs_patches", "romfs.bin"]);

export type GameVersionMode = "universal" | "specific";

export function normalizeTid(input: string): string {
  return input.toUpperCase().replace(/[^0-9A-F]/g, "").slice(0, 16);
}

export function validateTid(input: string): string {
  const tid = normalizeTid(input);
  if (!TID_PATTERN.test(tid)) {
    throw new ValidationError("tid", "TID 必须是 16 位十六进制（例如 0100XXXXXXXXXXXX）");
  }
  return tid;
}

export function isOfficialTitleId(tid: string): boolean {
  return TITLE_ID_PATTERN.test(tid);
}

export function validateReviewToken(input: string): string {
  const token = input.trim();
  if (!REVIEW_TOKEN_PATTERN.test(token)) {
    throw new ValidationError("reviewToken", "reviewToken 必须是 64 位小写十六进制字符串");
  }
  return token;
}

export function validateRequiredText(field: string, value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed === "") throw new ValidationError(field, "不能为空");
  if ([...trimmed].length > maxLength) throw new ValidationError(field, `不能超过 ${maxLength} 个字符`);
  return trimmed;
}

export function validateOptionalText(field: string, value: string | undefined, maxLength: number): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if ([...trimmed].length > maxLength) throw new ValidationError(field, `不能超过 ${maxLength} 个字符`);
  return trimmed;
}

export function validateAuthorLink(value: string | undefined): string | null {
  const trimmed = validateOptionalText("authorLink", value, LIMITS.authorLink);
  if (trimmed === null) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ValidationError("authorLink", "必须是合法 URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ValidationError("authorLink", "仅支持 http/https URL");
  }
  return trimmed;
}

export function validateGameVersions(mode: GameVersionMode, versions: string[] | undefined): string[] {
  if (mode === "universal") return [];
  if (!versions || versions.length === 0) {
    throw new ValidationError("gameVersions", "gameVersionMode=specific 时至少需要一个游戏版本");
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of versions) {
    const version = raw.trim();
    if (version === "") throw new ValidationError("gameVersions", "版本号不能为空");
    if (version.length > LIMITS.gameVersion) {
      throw new ValidationError("gameVersions", `单个版本号不能超过 ${LIMITS.gameVersion} 个字符`);
    }
    if (!GAME_VERSION_PATTERN.test(version)) {
      throw new ValidationError("gameVersions", `版本号 "${version}" 只能包含字母、数字、点号和短横线`);
    }
    if (seen.has(version)) throw new ValidationError("gameVersions", `版本号 "${version}" 重复`);
    seen.add(version);
    result.push(version);
  }
  return result;
}

export function validateScreenshotCount(total: number): void {
  if (total > LIMITS.maxScreenshots) {
    throw new ValidationError("screenshotPaths", `截图总数不能超过 ${LIMITS.maxScreenshots} 张`);
  }
}

export function validateCoverScreenshotIndex(index: number | null | undefined, totalScreenshots: number): number | null {
  if (index === undefined || index === null) return null;
  if (!Number.isInteger(index) || index < 0) {
    throw new ValidationError("coverScreenshotIndex", "必须是非负整数或 null");
  }
  if (index >= totalScreenshots) {
    throw new ValidationError("coverScreenshotIndex", `封面索引超出范围（当前共 ${totalScreenshots} 张截图）`);
  }
  return index;
}

export interface ZipInfo {
  sizeBytes: number;
  entryCount: number;
}

export async function inspectZip(filePath: string): Promise<ZipInfo> {
  const fileStat = await stat(filePath).catch(() => null);
  if (fileStat === null || !fileStat.isFile()) {
    throw new ValidationError("zipPath", `文件不存在或不是普通文件：${filePath}`);
  }
  if (fileStat.size > LIMITS.zipMaxBytes) {
    throw new ValidationError("zipPath", `压缩包 ${fileStat.size} 字节，超过上限 ${LIMITS.zipMaxBytes} 字节`);
  }
  if (fileStat.size === 0) {
    throw new ValidationError("zipPath", "压缩包是空文件");
  }

  return new Promise<ZipInfo>((resolve, reject) => {
    let settled = false;
    let zipFile: yauzl.ZipFile | undefined;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      try {
        zipFile?.close();
      } catch {
        // ignore close errors
      }
      reject(error);
    };

    yauzl.open(filePath, { lazyEntries: true, autoClose: true }, (error, opened) => {
      if (error || !opened) {
        reject(new ValidationError("zipPath", `无法读取 zip：${error?.message ?? "unknown error"}`));
        return;
      }
      zipFile = opened;

      let entryCount = 0;
      let hasRequiredFeature = false;

      zipFile.on("entry", (entry: yauzl.Entry) => {
        entryCount += 1;
        try {
          if ((entry.versionNeededToExtract & 0xff) > 63) {
            throw new ValidationError("zipPath", `不支持该压缩包版本（entry version ${entry.versionNeededToExtract}），请更换打包工具`);
          }
          if (!isAscii(entry.fileName)) {
            throw new ValidationError("zipPath", `压缩包内路径仅支持 ASCII 英文：${entry.fileName}`);
          }

          const segments = entry.fileName.split("/").filter(Boolean);
          if (segments.some((segment) => ZIP_FEATURE_SEGMENTS.has(segment))) {
            hasRequiredFeature = true;
          }
          if (!entry.fileName.endsWith("/") && entry.fileName.endsWith(".pchtxt")) {
            hasRequiredFeature = true;
          }
        } catch (validationError) {
          fail(validationError as Error);
          return;
        }
        zipFile?.readEntry();
      });

      zipFile.on("end", () => {
        if (settled) return;
        if (!hasRequiredFeature) {
          fail(
            new ValidationError(
              "zipPath",
              "压缩包内必须包含 romfs/exefs/cheats/exefs_patches/romfs.bin 目录，或 .pchtxt 文件",
            ),
          );
          return;
        }
        settled = true;
        resolve({ sizeBytes: fileStat.size, entryCount });
      });

      zipFile.on("error", (zipError: Error) => {
        fail(new ValidationError("zipPath", `zip 解析失败：${zipError.message}`));
      });

      zipFile.readEntry();
    });
  });
}

export type ScreenshotFormat = "jpeg" | "png" | "webp";

export interface ScreenshotInfo {
  sizeBytes: number;
  format: ScreenshotFormat;
}

export async function inspectScreenshot(filePath: string): Promise<ScreenshotInfo> {
  const fileStat = await stat(filePath).catch(() => null);
  if (fileStat === null || !fileStat.isFile()) {
    throw new ValidationError("screenshotPaths", `文件不存在或不是普通文件：${filePath}`);
  }
  if (fileStat.size > LIMITS.screenshotMaxBytes) {
    throw new ValidationError("screenshotPaths", `截图 ${filePath} 超过 10 MiB 限制`);
  }

  const handle = await open(filePath, "r");
  const header = Buffer.alloc(12);
  try {
    await handle.read(header, 0, header.length, 0);
  } finally {
    await handle.close();
  }

  const format = detectImageFormat(header);
  if (format === null) {
    throw new ValidationError("screenshotPaths", `截图 ${filePath} 不是 JPEG/PNG/WebP`);
  }
  return { sizeBytes: fileStat.size, format };
}

function detectImageFormat(buffer: Buffer): ScreenshotFormat | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpeg";
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "png";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

function isAscii(value: string): boolean {
  for (const character of value) {
    if (character.codePointAt(0)! > 127) return false;
  }
  return true;
}
