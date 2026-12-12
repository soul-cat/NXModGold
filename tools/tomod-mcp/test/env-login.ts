import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

interface ToolPayload {
  loggedIn?: boolean;
  autoLogin?: boolean;
  autoLoginSuppressed?: boolean;
  credentialsConfigured?: boolean;
  autoLoginError?: string | null;
  user?: { userId?: number; nickname?: string | null; identity?: string | null };
  items?: unknown[];
  total?: number;
  [key: string]: unknown;
}

function parsePayload(text: string): ToolPayload {
  const separator = text.indexOf("\n\n");
  return JSON.parse(separator >= 0 ? text.slice(separator + 2) : text) as ToolPayload;
}

async function main(): Promise<void> {
  const envFile = resolve(process.argv[2] ?? process.env.TOMOD_ENV_FILE ?? ".env");
  if (!existsSync(envFile)) {
    throw new Error(`env file not found: ${envFile}（传路径：npm run test:env-login -- /path/to/.env）`);
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: { TOMOD_ENV_FILE: envFile },
    cwd: process.cwd(),
    stderr: "inherit",
  });
  const mcp = new Client({ name: "tomod-env-login-check", version: "1.0.0" });

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolPayload> => {
    const result = await mcp.callTool({ name, arguments: args });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => (item.type === "text" ? (item.text ?? "") : ""))
      .join("\n");
    if (result.isError) throw new Error(text);
    return parsePayload(text);
  };

  try {
    await mcp.connect(transport);

    const status = await call("tomod_session_status");
    assert.equal(status.loggedIn, true, `env auto-login failed: ${status.autoLoginError ?? "unknown"}`);
    assert.equal(status.credentialsConfigured, true);
    console.log(
      `env auto-login ok: userId=${status.user?.userId ?? "?"} nickname=${status.user?.nickname ?? "?"} autoLogin=${status.autoLogin === true}`,
    );

    const requests = await call("tomod_list_my_requests", { status: "all" });
    console.log(`authenticated read ok: myRequests=${(requests.items ?? []).length} total=${requests.total ?? "?"}`);

    await call("tomod_logout");
    const after = await call("tomod_session_status");
    assert.equal(after.loggedIn, false, "session still active after logout");
    assert.equal(after.autoLoginSuppressed, true, "auto-login was not suppressed after explicit logout");
    console.log("logout ok: loggedIn=false autoLoginSuppressed=true");

    console.log("env login test passed");
  } finally {
    await mcp.close().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
