#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { TomodClient } from "./client.js";
import { config } from "./config.js";
import { registerPublishTools } from "./tools/publish.js";
import { registerReadTools } from "./tools/read.js";
import { registerSessionTools } from "./tools/session.js";
import { registerUpdateTools } from "./tools/update.js";

const client = new TomodClient(config.baseUrl);

const server = new McpServer(
  { name: "tomod-mcp", version: "0.1.0" },
  {
    instructions: [
      "tomod.cn（Switch Mod）MCP 服务。",
      "公开查询工具无需登录；作者操作用 tomod_login 登录，或通过环境变量 TOMOD_COOKIE + TOMOD_REQUEST_TOKEN 注入会话。",
      "若配置了 TOMOD_ACCOUNT / TOMOD_PASSWORD（支持 .env），首次需要登录的工具会懒登录；tomod_logout 会禁用本次进程的自动登录。",
      "所有写工具（upload/resubmit/update/withdraw）默认只做本地校验和预览，必须显式传 confirm=true 才会发送请求。",
      "写操作不会自动重试；网络错误或超时后先用 tomod_get_management_status / tomod_list_my_requests 确认是否已提交。",
      "上传/更新工具接收本地文件绝对路径（zip 与截图），服务端会先做与站点一致的前端校验。",
      "接口响应统一为 {success,data} / {success:false,errorCode,fieldErrors}；错误会以可读文本返回。",
    ].join("\n"),
  },
);

registerSessionTools(server, client);
registerReadTools(server, client);
registerPublishTools(server, client);
registerUpdateTools(server, client);

process.on("uncaughtException", (error) => {
  console.error(`[tomod-mcp] uncaught exception: ${error.stack ?? error.message}`);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  console.error(`[tomod-mcp] unhandled rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
  process.exit(1);
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[tomod-mcp] ready (base=${config.baseUrl})`);
