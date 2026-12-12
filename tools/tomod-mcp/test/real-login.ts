import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

interface Credentials {
  account: string;
  password: string;
}

interface ToolPayload {
  loggedIn?: boolean;
  user?: { userId?: number; nickname?: string | null; identity?: string | null };
  items?: Array<Record<string, unknown>>;
  total?: number;
  [key: string]: unknown;
}

function parseCredentials(text: string): Credentials {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

  const named = new Map<string, string>();
  for (const line of lines) {
    const index = line.indexOf("=");
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    const value = line.slice(index + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
    named.set(key, value);
  }

  const account =
    named.get("TOMOD_ACCOUNT") ?? named.get("ACCOUNT") ?? named.get("account");
  const password =
    named.get("TOMOD_PASSWORD") ?? named.get("PASSWORD") ?? named.get("password");
  if (account && password) return { account, password };

  const positional = lines.filter((line) => !line.includes("="));
  if (positional.length >= 2) return { account: positional[0], password: positional[1] };

  throw new Error("auth.env 格式无法识别：需要 account/password 两行，或 TOMOD_ACCOUNT/TOMOD_PASSWORD");
}

function parsePayload(text: string): ToolPayload {
  const separator = text.indexOf("\n\n");
  const json = separator >= 0 ? text.slice(separator + 2) : text;
  return JSON.parse(json) as ToolPayload;
}

async function main(): Promise<void> {
  const authPath = resolve(process.argv[2] ?? "auth.env");
  const credentials = parseCredentials(await readFile(authPath, "utf8"));

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: { TOMOD_BASE_URL: "https://tomod.cn", TOMOD_AUTO_LOGIN: "0" },
    cwd: process.cwd(),
    stderr: "inherit",
  });
  const mcp = new Client({ name: "tomod-login-check", version: "1.0.0" });

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolPayload> => {
    const result = await mcp.callTool({ name, arguments: args });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => (item.type === "text" ? (item.text ?? "") : ""))
      .join("\n");
    if (result.isError) throw new Error(text);
    return parsePayload(text);
  };

  let loggedIn = false;
  try {
    await mcp.connect(transport);

    const before = await call("tomod_session_status");
    console.log(`before login: loggedIn=${before.loggedIn === true}`);

    const login = await call("tomod_login", credentials);
    loggedIn = true;
    assert.equal(login.loggedIn, true, "login did not report loggedIn=true");
    console.log(
      `login ok: userId=${login.user?.userId ?? "?"} nickname=${login.user?.nickname ?? "?"} identity=${login.user?.identity ?? "?"}`,
    );

    const session = await call("tomod_session_status");
    assert.equal(session.loggedIn, true, "cookie session was not restored by /web/sessions/current");
    console.log("session restored from cookie: true");

    const requests = await call("tomod_list_my_requests", { status: "all" });
    const items = requests.items ?? [];
    console.log(`authenticated read ok: myRequests=${items.length} total=${requests.total ?? "?"}`);
    for (const item of items.slice(0, 5)) {
      console.log(
        `  - ${String(item.modName ?? item.modId ?? "?")} | type=${String(item.applicationType ?? "?")} | status=${String(item.status ?? "?")}`,
      );
    }

    await call("tomod_logout");
    loggedIn = false;
    const after = await call("tomod_session_status");
    assert.equal(after.loggedIn, false, "session still active after logout");
    console.log("logout ok: loggedIn=false");

    console.log("real login test passed");
  } finally {
    if (loggedIn) {
      await call("tomod_logout").catch(() => undefined);
    }
    await mcp.close().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
