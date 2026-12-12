import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TomodClient } from "../client.js";
import { validateReviewToken, validateTid } from "../validation.js";
import {
  cursorSchema,
  jsonResult,
  modIdSchema,
  requireLoggedIn,
  runTool,
  sortBySchema,
  validatePositiveInt,
  withQuery,
} from "./common.js";

export function registerReadTools(server: McpServer, client: TomodClient): void {
  server.registerTool(
    "tomod_search_games",
    {
      title: "搜索 / 浏览游戏",
      description: "公开接口：GET /api/v1/games。支持关键词与排序，返回分页游标。",
      inputSchema: {
        keyword: z.string().optional().describe("游戏名关键词，留空表示浏览"),
        sortBy: sortBySchema.default("updatedAt"),
        cursor: cursorSchema,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ keyword, sortBy, cursor }) =>
      runTool(async () => {
        const data = await client.get(
          withQuery("/api/v1/games", { sortBy, keyword: keyword?.trim(), cursor }),
        );
        return jsonResult(data);
      }),
  );

  server.registerTool(
    "tomod_get_game_mods",
    {
      title: "获取某游戏的 Mod 列表",
      description: "公开接口：GET /api/v1/games/{tid}/mods。可按游戏版本、Mod 类型、关键词筛选。",
      inputSchema: {
        tid: z.string().describe("16 位十六进制 Title ID"),
        sortBy: sortBySchema.default("updatedAt"),
        keyword: z.string().optional(),
        gameVersion: z.string().default("all").describe("游戏版本；all 表示不过滤"),
        modType: z.string().default("all").describe("Mod 类型；all 表示不过滤"),
        cursor: cursorSchema,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ tid, sortBy, keyword, gameVersion, modType, cursor }) =>
      runTool(async () => {
        const normalizedTid = validateTid(tid);
        const data = await client.get(
          withQuery(`/api/v1/games/${encodeURIComponent(normalizedTid)}/mods`, {
            sortBy,
            keyword: keyword?.trim(),
            gameVersion: gameVersion === "all" ? undefined : gameVersion,
            modType: modType === "all" ? undefined : modType,
            cursor,
          }),
        );
        return jsonResult(data);
      }),
  );

  server.registerTool(
    "tomod_list_mods",
    {
      title: "浏览全部 Mod",
      description: "公开接口：GET /api/v1/mods。支持关键词、类型与排序。",
      inputSchema: {
        keyword: z.string().optional(),
        modType: z.string().default("all").describe("Mod 类型；all 表示不过滤"),
        sortBy: sortBySchema.default("updatedAt"),
        cursor: cursorSchema,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ keyword, modType, sortBy, cursor }) =>
      runTool(async () => {
        const data = await client.get(
          withQuery("/api/v1/mods", {
            sortBy,
            keyword: keyword?.trim(),
            modType: modType === "all" ? undefined : modType,
            cursor,
          }),
        );
        return jsonResult(data);
      }),
  );

  server.registerTool(
    "tomod_get_mod",
    {
      title: "获取 Mod 详情",
      description: "公开接口：GET /api/v1/mods/{modId}。返回标题、作者、截图、下载量、版本等信息。",
      inputSchema: { modId: modIdSchema },
      annotations: { readOnlyHint: true },
    },
    async ({ modId }) =>
      runTool(async () => {
        const id = validatePositiveInt(modId, "modId");
        const data = await client.get(`/api/v1/mods/${id}`);
        return jsonResult(data);
      }),
  );

  server.registerTool(
    "tomod_get_mod_update_records",
    {
      title: "获取 Mod 更新记录",
      description: "公开接口：GET /api/v1/mods/{modId}/updateRecords。返回每次换文件时的 updateContent 与发布时间。",
      inputSchema: { modId: modIdSchema, cursor: cursorSchema },
      annotations: { readOnlyHint: true },
    },
    async ({ modId, cursor }) =>
      runTool(async () => {
        const id = validatePositiveInt(modId, "modId");
        const data = await client.get(withQuery(`/api/v1/mods/${id}/updateRecords`, { cursor }));
        return jsonResult(data);
      }),
  );

  server.registerTool(
    "tomod_list_mod_types",
    {
      title: "获取 Mod 类型列表",
      description: "公开接口：GET /api/v1/modTypes。上传/修改时 modType 必须来自该列表。",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      runTool(async () => {
        const data = await client.get("/api/v1/modTypes");
        return jsonResult(data);
      }),
  );

  server.registerTool(
    "tomod_lookup_title",
    {
      title: "按 TID 查询游戏",
      description: "公开接口：GET /api/v1/gameLookups/{tid}。返回 isKnown / gameName / coverImageUrl；isKnown=false 时需要手填游戏名。",
      inputSchema: { tid: z.string().describe("16 位十六进制 Title ID") },
      annotations: { readOnlyHint: true },
    },
    async ({ tid }) =>
      runTool(async () => {
        const normalizedTid = validateTid(tid);
        const data = await client.get(`/api/v1/gameLookups/${encodeURIComponent(normalizedTid)}`);
        return jsonResult(data);
      }),
  );

  server.registerTool(
    "tomod_search_titles",
    {
      title: "按关键词查询游戏标题",
      description: "公开接口：GET /api/v1/gameLookups?keyword=...。用于上传前查找 TID。",
      inputSchema: {
        keyword: z.string().min(1).describe("游戏名关键词"),
        cursor: cursorSchema,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ keyword, cursor }) =>
      runTool(async () => {
        const data = await client.get(withQuery("/api/v1/gameLookups", { keyword: keyword.trim(), cursor }));
        return jsonResult(data);
      }),
  );

  server.registerTool(
    "tomod_get_my_mod",
    {
      title: "获取我的 Mod 详情",
      description: "需登录：GET /api/v1/users/current/mods/{modId}。包含 publicationStatus、latestRequest、reviewToken 等作者信息。",
      inputSchema: { modId: modIdSchema },
      annotations: { readOnlyHint: true },
    },
    async ({ modId }) =>
      runTool(async () => {
        await requireLoggedIn(client);
        const id = validatePositiveInt(modId, "modId");
        const data = await client.get(`/api/v1/users/current/mods/${id}`);
        return jsonResult(data);
      }),
  );

  server.registerTool(
    "tomod_get_management_status",
    {
      title: "查询 Mod 管理状态",
      description:
        "需登录：GET /api/v1/mods/{modId}/managementStatus。unfinishedRequestStatus 为 pending/processing 时不能发起新的修改。",
      inputSchema: { modId: modIdSchema },
      annotations: { readOnlyHint: true },
    },
    async ({ modId }) =>
      runTool(async () => {
        await requireLoggedIn(client);
        const id = validatePositiveInt(modId, "modId");
        const data = await client.get(`/api/v1/mods/${id}/managementStatus`);
        return jsonResult(data);
      }),
  );

  server.registerTool(
    "tomod_get_change_draft",
    {
      title: "获取修改草稿",
      description:
        "需登录：GET /api/v1/mods/{modId}/changeDraft。返回当前元数据、截图、requiresReplacementFile 等；带 reviewToken 时用于重提场景。",
      inputSchema: {
        modId: modIdSchema,
        reviewToken: z.string().optional().describe("64 位小写十六进制；重提被拒申请时使用"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ modId, reviewToken }) =>
      runTool(async () => {
        await requireLoggedIn(client);
        const id = validatePositiveInt(modId, "modId");
        const token = reviewToken === undefined ? undefined : validateReviewToken(reviewToken);
        const data = await client.get(
          withQuery(`/api/v1/mods/${id}/changeDraft`, { reviewToken: token }),
        );
        return jsonResult(data);
      }),
  );

  server.registerTool(
    "tomod_list_my_requests",
    {
      title: "列出我的审核申请",
      description: "需登录：GET /api/v1/users/current/modReviewRequests。用于跟踪发布/修改/重提的审核进度。",
      inputSchema: {
        status: z
          .enum(["all", "pending", "processing", "rejected", "recovering", "invalid", "withdrawn"])
          .default("all"),
        keyword: z.string().optional(),
        cursor: cursorSchema,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ status, keyword, cursor }) =>
      runTool(async () => {
        await requireLoggedIn(client);
        const data = await client.get(
          withQuery("/api/v1/users/current/modReviewRequests", {
            status: status === "all" ? undefined : status,
            keyword: keyword?.trim(),
            cursor,
          }),
        );
        return jsonResult(data);
      }),
  );
}
