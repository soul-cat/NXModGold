import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TomodClient } from "../client.js";
import { ValidationError } from "../errors.js";
import {
  LIMITS,
  validateAuthorLink,
  validateCoverScreenshotIndex,
  validateGameVersions,
  validateOptionalText,
  validateRequiredText,
  validateReviewToken,
  validateScreenshotCount,
  type GameVersionMode,
} from "../validation.js";
import {
  inspectUploadFiles,
  jsonResult,
  maskSecret,
  modIdSchema,
  previewResult,
  requireLoggedIn,
  runTool,
  validatePositiveInt,
  withQuery,
} from "./common.js";

interface CurrentMetadata {
  tid: string;
  gameName?: string | null;
  modName: string;
  modType: string;
  description?: string | null;
  authorName?: string | null;
  authorLink?: string | null;
  gameVersionMode?: GameVersionMode | "unknown" | string;
  gameVersions?: string[];
  [key: string]: unknown;
}

interface CurrentScreenshot {
  screenshotId: number;
  isCover?: boolean;
  imageUrl?: string;
}

interface ChangeDraft {
  modId: number;
  currentMetadata: CurrentMetadata;
  currentScreenshots?: CurrentScreenshot[];
  currentFileSizeBytes?: number;
  requiresReplacementFile?: boolean;
  resubmissionRequest?: unknown;
  [key: string]: unknown;
}

interface ManagementStatus {
  modId: number;
  unfinishedRequestStatus?: "pending" | "processing" | null;
  [key: string]: unknown;
}

interface UpdateFields {
  modId: number;
  requestReason: string;
  modName?: string;
  description?: string;
  modType?: string;
  authorName?: string;
  authorLink?: string;
  gameVersionMode?: GameVersionMode;
  gameVersions?: string[];
  retainedScreenshotIds?: number[];
  reusedScreenshotIds?: number[];
  newScreenshotPaths?: string[];
  coverScreenshotIndex?: number | null;
  reviewToken?: string;
  zipPath?: string;
  updateContent?: string;
}

interface PreparedUpdate {
  endpoint: string;
  draft: ChangeDraft;
  metadata: Record<string, unknown>;
  files: Awaited<ReturnType<typeof inspectUploadFiles>>;
}

const updateInputShape = {
  modId: modIdSchema,
  requestReason: z.string().describe("修改原因，1–200 字符（必填）"),
  modName: z.string().optional().describe("不传则沿用当前值"),
  description: z.string().optional().describe("不传则沿用当前值"),
  modType: z.string().optional().describe("不传则沿用当前值"),
  authorName: z.string().optional().describe("传空字符串表示清空"),
  authorLink: z.string().optional().describe("传空字符串表示清空"),
  gameVersionMode: z.enum(["universal", "specific"]).optional(),
  gameVersions: z.array(z.string()).optional(),
  retainedScreenshotIds: z.array(z.number().int().positive()).optional().describe("默认保留当前全部截图"),
  reusedScreenshotIds: z.array(z.number().int().positive()).optional(),
  newScreenshotPaths: z.array(z.string()).max(LIMITS.maxScreenshots).optional(),
  coverScreenshotIndex: z.number().int().min(0).nullable().optional().describe("合并后截图列表中的封面下标；null 表示无封面"),
  reviewToken: z.string().optional().describe("被拒修改申请的重提 token（64 位小写十六进制）"),
  confirm: z.boolean().optional().describe("false/省略时只做校验与预览；true 才真正提交"),
};

export function registerUpdateTools(server: McpServer, client: TomodClient): void {
  server.registerTool(
    "tomod_update_mod_metadata",
    {
      title: "修改 Mod 元数据 / 截图（不换文件）",
      description:
        "POST /api/v1/mods/{modId}/metadataUpdateRequests。自动读取 changeDraft 合并字段；若 requiresReplacementFile=true 必须改用 tomod_update_mod_file。默认 dry run，confirm=true 才发送。",
      inputSchema: updateInputShape,
      annotations: { openWorldHint: true },
    },
    async (input) =>
      runTool(async () => {
        await requireLoggedIn(client);
        const prepared = await prepareUpdate(client, input, { withFile: false });
        if (input.confirm !== true) {
          return previewResult(
            {
              endpoint: prepared.endpoint,
              requiresReplacementFile: prepared.draft.requiresReplacementFile === true,
              metadata: prepared.metadata,
              files: prepared.files,
            },
            `修改预览：modId=${input.modId}`,
          );
        }

        const result = await client.upload<unknown>(prepared.endpoint, {
          metadata: prepared.metadata,
          screenshotPaths: input.newScreenshotPaths ?? [],
          screenshotField: "newScreenshots",
        });
        return jsonResult(
          { submitted: true, result },
          `已提交修改申请 modId=${input.modId}，等待审核。可用 tomod_list_my_requests 跟踪进度。`,
        );
      }),
  );

  server.registerTool(
    "tomod_update_mod_file",
    {
      title: "更新 Mod 文件（新版本）",
      description:
        "POST /api/v1/mods/{modId}/fileUpdateRequests。必须提供新 zip 与 updateContent（1–100 字）。默认 dry run，confirm=true 才发送。",
      inputSchema: {
        ...updateInputShape,
        zipPath: z.string().describe("新版本 zip 的本地绝对路径"),
        updateContent: z.string().describe("本次更新说明，1–100 字符（写入公开更新记录）"),
      },
      annotations: { openWorldHint: true },
    },
    async (input) =>
      runTool(async () => {
        await requireLoggedIn(client);
        const prepared = await prepareUpdate(client, input, { withFile: true, updateContent: input.updateContent });
        if (input.confirm !== true) {
          return previewResult(
            {
              endpoint: prepared.endpoint,
              metadata: prepared.metadata,
              files: prepared.files,
            },
            `文件更新预览：modId=${input.modId}`,
          );
        }

        const result = await client.upload<unknown>(prepared.endpoint, {
          metadata: prepared.metadata,
          zipPath: input.zipPath,
          screenshotPaths: input.newScreenshotPaths ?? [],
          screenshotField: "newScreenshots",
        });
        return jsonResult(
          { submitted: true, result },
          `已提交文件更新 modId=${input.modId}，等待审核。`,
        );
      }),
  );

  server.registerTool(
    "tomod_withdraw_request",
    {
      title: "撤回待审申请",
      description:
        "POST /api/v1/mods/{modId}/withdrawalRequests，body {reviewToken}。仅 pending 申请可撤回。默认预览，confirm=true 才发送。",
      inputSchema: {
        modId: modIdSchema,
        reviewToken: z.string().describe("待审申请的 64 位小写十六进制 reviewToken"),
        confirm: z.boolean().optional(),
      },
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async ({ modId, reviewToken, confirm }) =>
      runTool(async () => {
        await requireLoggedIn(client);
        const id = validatePositiveInt(modId, "modId");
        const token = validateReviewToken(reviewToken);
        if (confirm !== true) {
          return previewResult(
            {
              endpoint: `POST /api/v1/mods/${id}/withdrawalRequests`,
              modId: id,
              reviewToken: maskSecret(token),
            },
            `撤回预览：modId=${id}`,
          );
        }
        const result = await client.postJson<unknown>(`/api/v1/mods/${id}/withdrawalRequests`, { reviewToken: token });
        return jsonResult({ withdrawn: true, result }, `已撤回 modId=${id} 的待审申请。`);
      }),
  );
}

async function prepareUpdate(
  client: TomodClient,
  input: UpdateFields,
  options: { withFile: boolean; updateContent?: string },
): Promise<PreparedUpdate> {
  const modId = validatePositiveInt(input.modId, "modId");
  const requestReason = validateRequiredText("requestReason", input.requestReason, LIMITS.requestReason);
  const reviewToken = input.reviewToken === undefined ? null : validateReviewToken(input.reviewToken);

  const status = await client.get<ManagementStatus>(`/api/v1/mods/${modId}/managementStatus`);
  const unfinished = status.unfinishedRequestStatus ?? null;
  if (unfinished !== null) {
    throw new ValidationError(
      "modId",
      `该 Mod 已有未完成的申请（${unfinished}），不能再次发起修改。请先用 tomod_list_my_requests 查看。`,
    );
  }

  const draft = await client.get<ChangeDraft>(
    withQuery(`/api/v1/mods/${modId}/changeDraft`, { reviewToken: reviewToken ?? undefined }),
  );
  if (draft.modId !== modId) {
    throw new ValidationError("modId", "changeDraft 返回的 modId 与请求不一致");
  }
  if (options.withFile !== true && draft.requiresReplacementFile === true) {
    throw new ValidationError(
      "modId",
      "该修改要求替换文件（requiresReplacementFile=true），请使用 tomod_update_mod_file。",
    );
  }

  const current = draft.currentMetadata;
  const currentScreenshots = draft.currentScreenshots ?? [];
  const currentIds = currentScreenshots.map((screenshot) => screenshot.screenshotId);

  const modName = input.modName !== undefined
    ? validateRequiredText("modName", input.modName, LIMITS.modName)
    : validateRequiredText("modName", current.modName, LIMITS.modName);

  const currentDescription = current.description ?? "";
  const description = input.description !== undefined
    ? validateRequiredText("description", input.description, LIMITS.description)
    : validateRequiredText("description", currentDescription, LIMITS.description);

  const modType = input.modType !== undefined
    ? validateRequiredText("modType", input.modType, 128)
    : validateRequiredText("modType", current.modType, 128);

  const authorName = input.authorName !== undefined
    ? validateOptionalText("authorName", input.authorName, LIMITS.authorName)
    : validateOptionalText("authorName", current.authorName ?? undefined, LIMITS.authorName);

  const authorLink = input.authorLink !== undefined
    ? validateAuthorLink(input.authorLink)
    : validateAuthorLink(current.authorLink ?? undefined);

  const mode = resolveGameVersionMode(input.gameVersionMode, current.gameVersionMode);
  const gameVersions = input.gameVersions !== undefined
    ? validateGameVersions(mode, input.gameVersions)
    : validateGameVersions(mode, current.gameVersions ?? []);

  const retainedScreenshotIds = input.retainedScreenshotIds ?? currentIds;
  validateRetainedIds(retainedScreenshotIds, currentIds);
  const reusedScreenshotIds = validateReusedIds(input.reusedScreenshotIds ?? [], retainedScreenshotIds);

  const newScreenshotPaths = input.newScreenshotPaths ?? [];
  validateScreenshotCount(retainedScreenshotIds.length + reusedScreenshotIds.length + newScreenshotPaths.length);

  if (options.withFile && (input.zipPath === undefined || input.zipPath.trim() === "")) {
    throw new ValidationError("zipPath", "缺少新版本 zip 路径");
  }
  const files = await inspectUploadFiles(options.withFile ? input.zipPath : undefined, newScreenshotPaths);

  const currentCoverIndex = findCurrentCoverIndex(currentScreenshots);
  const coverScreenshotIndex = resolveCoverIndex(
    input.coverScreenshotIndex,
    retainedScreenshotIds,
    currentScreenshots,
    currentCoverIndex,
    retainedScreenshotIds.length + reusedScreenshotIds.length + newScreenshotPaths.length,
  );

  const metadataChanged =
    modName !== (current.modName ?? "") ||
    description !== (current.description ?? "") ||
    modType !== (current.modType ?? "") ||
    (authorName ?? "") !== (current.authorName ?? "") ||
    (authorLink ?? "") !== (current.authorLink ?? "") ||
    mode !== current.gameVersionMode ||
    JSON.stringify(gameVersions) !== JSON.stringify(current.gameVersions ?? []);
  const screenshotsChanged =
    newScreenshotPaths.length > 0 ||
    reusedScreenshotIds.length > 0 ||
    JSON.stringify(retainedScreenshotIds) !== JSON.stringify(currentIds) ||
    coverScreenshotIndex !== currentCoverIndex;

  if (!options.withFile && !metadataChanged && !screenshotsChanged) {
    throw new ValidationError("modId", "没有检测到内容变更（元数据、截图与封面均未变化）");
  }

  const metadata: Record<string, unknown> = {
    tid: current.tid,
    gameName: null,
    modName,
    description,
    modType,
    authorName,
    authorLink,
    gameVersionMode: mode,
    gameVersions,
    coverScreenshotIndex,
    requestReason,
    retainedScreenshotIds,
    reusedScreenshotIds,
  };
  if (reviewToken !== null) metadata.reviewToken = reviewToken;

  const endpoint = `/api/v1/mods/${modId}/${options.withFile ? "fileUpdateRequests" : "metadataUpdateRequests"}`;

  if (options.withFile) {
    metadata.updateContent = validateRequiredText("updateContent", options.updateContent ?? "", LIMITS.updateContent);
  }

  return { endpoint, draft, metadata, files };
}

function resolveGameVersionMode(
  override: GameVersionMode | undefined,
  current: string | undefined,
): GameVersionMode {
  if (override !== undefined) return override;
  if (current === "universal" || current === "specific") return current;
  throw new ValidationError("gameVersionMode", "当前草稿缺少可用的版本模式，请显式指定 universal 或 specific");
}

function validateRetainedIds(retained: number[], currentIds: number[]): void {
  const available = new Set(currentIds);
  const seen = new Set<number>();
  for (const id of retained) {
    if (!Number.isSafeInteger(id) || id < 1) throw new ValidationError("retainedScreenshotIds", "截图 ID 必须是正整数");
    if (!available.has(id)) throw new ValidationError("retainedScreenshotIds", `截图 ID ${id} 不在当前 Mod 截图中`);
    if (seen.has(id)) throw new ValidationError("retainedScreenshotIds", `截图 ID ${id} 重复`);
    seen.add(id);
  }
}

function validateReusedIds(reused: number[], retained: number[]): number[] {
  const retainedSet = new Set(retained);
  const seen = new Set<number>();
  for (const id of reused) {
    if (!Number.isSafeInteger(id) || id < 1) throw new ValidationError("reusedScreenshotIds", "截图 ID 必须是正整数");
    if (retainedSet.has(id)) {
      throw new ValidationError("reusedScreenshotIds", `截图 ID ${id} 已在保留列表中，不能重复复用`);
    }
    if (seen.has(id)) throw new ValidationError("reusedScreenshotIds", `截图 ID ${id} 重复`);
    seen.add(id);
  }
  return reused;
}

function findCurrentCoverIndex(screenshots: CurrentScreenshot[]): number | null {
  const index = screenshots.findIndex((screenshot) => screenshot.isCover === true);
  return index >= 0 ? index : null;
}

function resolveCoverIndex(
  inputCover: number | null | undefined,
  retained: number[],
  currentScreenshots: CurrentScreenshot[],
  currentCoverIndex: number | null,
  totalScreenshots: number,
): number | null {
  if (inputCover !== undefined) {
    return validateCoverScreenshotIndex(inputCover, totalScreenshots);
  }
  if (currentCoverIndex === null) return null;
  const coverId = currentScreenshots[currentCoverIndex]?.screenshotId;
  if (coverId === undefined) return null;
  const mergedIndex = retained.indexOf(coverId);
  return mergedIndex >= 0 ? mergedIndex : null;
}
