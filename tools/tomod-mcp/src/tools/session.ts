import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TomodClient } from "../client.js";
import { ValidationError, formatError } from "../errors.js";
import { jsonResult, runTool } from "./common.js";

export function registerSessionTools(server: McpServer, client: TomodClient): void {
  server.registerTool(
    "tomod_login",
    {
      title: "登录 tomod",
      description:
        "使用 tomod.cn 账号密码登录。会话 Cookie 与 requestToken 仅保存在当前 MCP 进程内存中，不会写入磁盘。密码不会出现在返回结果里。",
      inputSchema: {
        account: z.string().describe("账号（站内限制为字母数字，最长 20）"),
        password: z.string().describe("密码（站内限制最长 32）"),
      },
      annotations: { openWorldHint: true },
    },
    async ({ account, password }) =>
      runTool(async () => {
        const normalizedAccount = account.trim();
        if (normalizedAccount === "") throw new ValidationError("account", "不能为空");
        if (normalizedAccount.length > 20) throw new ValidationError("account", "不能超过 20 个字符");
        if (!/^[A-Za-z0-9]+$/.test(normalizedAccount)) {
          throw new ValidationError("account", "只能包含字母和数字");
        }
        if (password === "") throw new ValidationError("password", "不能为空");
        if (password.length > 32) throw new ValidationError("password", "不能超过 32 个字符");

        const session = await client.login(normalizedAccount, password);
        return jsonResult(
          {
            loggedIn: true,
            user: session.user,
            requestToken: "已获取（不对外显示）",
          },
          `已登录：${session.user.nickname ?? session.user.userId}`,
        );
      }),
  );

  server.registerTool(
    "tomod_session_status",
    {
      title: "查看会话状态",
      description:
        "检查当前会话是否有效。若配置了 TOMOD_ACCOUNT/TOMOD_PASSWORD（或 .env），没有会话时会自动登录并返回状态；也会刷新 requestToken。",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      runTool(async () => {
        let autoLogin = false;
        let autoLoginError: string | null = null;
        let session = await client.loadSession();

        if (session === null && client.credentialsConfigured && !client.autoLoginSuppressed) {
          try {
            await client.ensureSession();
            session = await client.loadSession();
            autoLogin = true;
          } catch (error) {
            autoLoginError = formatError(error);
          }
        }

        const state = {
          credentialsConfigured: client.credentialsConfigured,
          autoLoginSuppressed: client.autoLoginSuppressed,
          autoLoginError,
        };

        if (session === null) {
          return jsonResult(
            { loggedIn: false, ...state },
            autoLoginError === null ? "未登录，或会话已失效。" : "自动登录失败。",
          );
        }
        return jsonResult(
          { loggedIn: true, user: session.user, autoLogin, ...state },
          `已登录：${session.user.nickname ?? session.user.userId}${autoLogin ? "（来自 .env 自动登录）" : ""}`,
        );
      }),
  );

  server.registerTool(
    "tomod_logout",
    {
      title: "退出登录",
      description: "调用 DELETE /api/v1/web/sessions/current 注销服务端会话，并清空本地内存中的 Cookie 与 requestToken。",
      inputSchema: {},
      annotations: { openWorldHint: true },
    },
    async () =>
      runTool(async () => {
        await client.logout();
        return jsonResult({ loggedIn: false }, "已退出登录，本地会话已清空。");
      }),
  );
}
