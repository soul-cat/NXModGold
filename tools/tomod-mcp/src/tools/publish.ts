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
  validateTid,
  type GameVersionMode,
} from "../validation.js";
import {
  inspectUploadFiles,
  jsonResult,
  modIdSchema,
  previewResult,
  requireLoggedIn,
  runTool,
  validatePositiveInt,
} from "./common.js";

interface TitleLookup {
  tid?: string;
  isKnown?: boolean;
  gameName?: string | null;
  coverImageUrl?: string | null;
  [key: string]: unknown;
}

interface NewModFields {
  tid: string;
  gameName?: string;
  modName: string;
  modType: string;
  description: string;
  authorName?: string;
  authorLink?: string;
  gameVersionMode: GameVersionMode;
  gameVersions?: string[];
  coverScreenshotIndex?: number;
  zipPath: string;
  screenshotPaths?: string[];
}

const newModInputShape = {
  tid: z.string().describe("16 位十六进制 Title ID"),
  gameName: z.string().optional().describe("未知游戏（isKnown=false）时必填；已知游戏会忽略"),
  modName: z.string().describe("Mod 名称，最长 64"),
  modType: z.string().describe("Mod 类型，取值来自 tomod_list_mod_types"),
  description: z.string().describe("Mod 描述，最长 2000"),
  authorName: z.string().optional().describe("作者名，最长 64"),
  authorLink: z.string().optional().describe("作者链接（http/https），最长 2048"),
  gameVersionMode: z.enum(["universal", "specific"]),
  gameVersions: z.array(z.string()).optional().describe("gameVersionMode=specific 时至少一个；每项 ≤32"),
  coverScreenshotIndex: z.number().int().min(0).optional().describe("封面截图下标（从 0 开始）"),
  zipPath: z.string().describe("本地 zip 绝对路径"),
  screenshotPaths: z.array(z.string()).max(LIMITS.maxScreenshots).optional().describe("本地截图路径，最多 2 张"),
  confirm: z.boolean().optional().describe("false/省略时只做校验与预览；true 才真正上传"),
};

export function registerPublishTools(server: McpServer, client: TomodClient): void {
  server.registerTool(
    "tomod_upload_mod",
    {
      title: "上传并发布 Mod",
      description:
        "发布新 Mod：先本地校验 TID/字段/zip/截图，再 POST /api/v1/mods（multipart）。默认 dry run；必须显式 confirm=true 才会发送。写操作不会自动重试。",
      inputSchema: newModInputShape,
      annotations: { openWorldHint: true },
    },
    async (input) =>
      runTool(async () => {
        const prepared = await prepareNewMod(client, input);
        if (input.confirm !== true) {
          return previewResult(
            {
              endpoint: "POST /api/v1/mods",
              loggedIn: client.hasSession,
              title: prepared.title,
              metadata: prepared.metadata,
              files: prepared.files,
              notes: prepared.notes,
            },
            `发布预览：${prepared.metadata.modName}（${prepared.metadata.tid}）`,
          );
        }

        await requireLoggedIn(client);
        const result = await client.upload<unknown>("/api/v1/mods", {
          metadata: prepared.metadata,
          zipPath: input.zipPath,
          screenshotPaths: input.screenshotPaths ?? [],
          screenshotField: "screenshots",
        });
        return jsonResult(
          { submitted: true, result },
          `已提交《${prepared.metadata.modName}》，等待审核。可用 tomod_list_my_requests 跟踪进度。`,
        );
      }),
  );

  server.registerTool(
    "tomod_resubmit_mod",
    {
      title: "重新提交被拒/撤回的 Mod",
      description:
        "对 rejected/withdrawn 的投稿重新提交：POST /api/v1/mods/{modId}/resubmissionRequests。建议先用 tomod_get_my_mod 读取原申请内容。默认 dry run；confirm=true 才发送。",
      inputSchema: {
        ...newModInputShape,
        modId: modIdSchema.describe("原 Mod ID"),
        reviewToken: z.string().describe("原申请的 64 位小写十六进制 reviewToken"),
        reusedScreenshotIds: z.array(z.number().int().positive()).optional().describe("复用原申请中的截图 ID"),
      },
      annotations: { openWorldHint: true },
    },
    async (input) =>
      runTool(async () => {
        await requireLoggedIn(client);
        const modId = validatePositiveInt(input.modId, "modId");
        const reviewToken = validateReviewToken(input.reviewToken);
        const prepared = await prepareNewMod(client, input, input.reusedScreenshotIds ?? []);

        const metadata: Record<string, unknown> = {
          ...prepared.metadata,
          reviewToken,
        };
        if (input.reusedScreenshotIds && input.reusedScreenshotIds.length > 0) {
          metadata.reusedScreenshotIds = input.reusedScreenshotIds;
        }

        const endpoint = `/api/v1/mods/${modId}/resubmissionRequests`;
        if (input.confirm !== true) {
          return previewResult(
            {
              endpoint: `POST ${endpoint}`,
              title: prepared.title,
              metadata,
              files: prepared.files,
              notes: prepared.notes,
            },
            `重新提交预览：modId=${modId}`,
          );
        }

        const result = await client.upload<unknown>(endpoint, {
          metadata,
          zipPath: input.zipPath,
          screenshotPaths: input.screenshotPaths ?? [],
          screenshotField: "screenshots",
        });
        return jsonResult(
          { submitted: true, result },
          `已重新提交 modId=${modId}，等待审核。`,
        );
      }),
  );
}

interface PreparedNewMod {
  title: TitleLookup;
  metadata: Record<string, unknown>;
  files: Awaited<ReturnType<typeof inspectUploadFiles>>;
  notes: string[];
}

async function prepareNewMod(
  client: TomodClient,
  input: NewModFields,
  reusedScreenshotIds: number[] = [],
): Promise<PreparedNewMod> {
  const tid = validateTid(input.tid);
  const modName = validateRequiredText("modName", input.modName, LIMITS.modName);
  const description = validateRequiredText("description", input.description, LIMITS.description);
  const modType = validateRequiredText("modType", input.modType, 128);
  const authorName = validateOptionalText("authorName", input.authorName, LIMITS.authorName);
  const authorLink = validateAuthorLink(input.authorLink);
  const gameVersions = validateGameVersions(input.gameVersionMode, input.gameVersions);
  const screenshotPaths = input.screenshotPaths ?? [];
  const reused = validateReusedScreenshotIds(reusedScreenshotIds);

  validateScreenshotCount(reused.length + screenshotPaths.length);
  const files = await inspectUploadFiles(input.zipPath, screenshotPaths);
  validateCoverScreenshotIndex(input.coverScreenshotIndex, reused.length + files.screenshots.length);

  const title = await client.get<TitleLookup>(`/api/v1/gameLookups/${encodeURIComponent(tid)}`);
  const isKnown = title.isKnown === true;
  const notes: string[] = [];

  let gameName: string | null = null;
  if (isKnown) {
    if (input.gameName !== undefined && input.gameName.trim() !== "") {
      notes.push("该 TID 已被站点识别，已按前端行为忽略传入的 gameName。");
    }
  } else {
    gameName = validateRequiredText("gameName", input.gameName ?? "", LIMITS.gameName);
  }

  const metadata: Record<string, unknown> = {
    tid,
    gameName,
    modName,
    description,
    modType,
    authorName,
    authorLink,
    gameVersionMode: input.gameVersionMode,
    gameVersions,
    coverScreenshotIndex: input.coverScreenshotIndex ?? null,
  };

  return { title, metadata, files, notes };
}

function validateReusedScreenshotIds(ids: number[]): number[] {
  const seen = new Set<number>();
  for (const id of ids) {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new ValidationError("reusedScreenshotIds", "截图 ID 必须是正整数");
    }
    if (seen.has(id)) throw new ValidationError("reusedScreenshotIds", `截图 ID ${id} 重复`);
    seen.add(id);
  }
  return ids;
}
