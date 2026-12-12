import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

interface RecordedRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

const recorded: RecordedRequest[] = [];
const token = "tok123";
const pngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lHkAAAAASUVORK5CYII=";

function sendJson(response: ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(payload));
}

function sendSuccess(response: ServerResponse, data: unknown): void {
  sendJson(response, 200, { success: true, data });
}

function sendError(response: ServerResponse, status: number, errorCode: string): void {
  sendJson(response, status, { success: false, errorCode });
}

function isAuthenticated(headers: IncomingHttpHeaders): boolean {
  return (headers.cookie ?? "").includes("sid=abc123");
}

async function main(): Promise<void> {
  const tempDir = await mkdtemp(join(tmpdir(), "tomod-smoke-"));
  const modDir = join(tempDir, "mod");
  await mkdir(join(modDir, "romfs"), { recursive: true });
  await writeFile(join(modDir, "romfs", "test.txt"), "hello");
  const zipPath = join(tempDir, "mod.zip");
  execFileSync("zip", ["-q", "-r", zipPath, "romfs"], { cwd: modDir });
  const screenshotPath = join(tempDir, "shot.png");
  await writeFile(screenshotPath, Buffer.from(pngBase64, "base64"));

  const httpServer = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const method = request.method ?? "GET";

    recorded.push({ method, path, headers: request.headers, body });

    if (method === "POST" && path === "/api/v1/web/sessions") {
      const payload = JSON.parse(body.toString("utf8")) as { account?: string; password?: string };
      if (payload.account !== "tester" || payload.password !== "secret") {
        return sendError(response, 401, "invalidCredentials");
      }
      return sendJson(
        response,
        200,
        { success: true, data: { user: { userId: 1, nickname: "tester", identity: "user" }, requestToken: token } },
        { "set-cookie": "sid=abc123; Path=/; HttpOnly; SameSite=Lax" },
      );
    }

    if (path === "/api/v1/web/sessions/current" && method === "GET") {
      if (!isAuthenticated(request.headers)) return sendError(response, 401, "invalidSession");
      return sendSuccess(response, { user: { userId: 1, nickname: "tester", identity: "user" }, requestToken: token });
    }

    if (path === "/api/v1/web/sessions/current" && method === "DELETE") {
      if (request.headers["x-request-token"] !== token) return sendError(response, 403, "invalidRequestToken");
      return sendSuccess(response, null);
    }

    if (path === "/api/v1/games" && method === "GET") {
      return sendSuccess(response, {
        items: [{ tid: "0100ABCD1234EF56", gameName: "Mock Game", modCount: 1 }],
        nextCursor: null,
        hasMore: false,
        total: 1,
      });
    }

    if (path.startsWith("/api/v1/gameLookups/") && method === "GET") {
      const tid = decodeURIComponent(path.slice("/api/v1/gameLookups/".length));
      return sendSuccess(response, { tid, isKnown: true, gameName: "Mock Game", coverImageUrl: null });
    }

    if (path === "/api/v1/mods/123/managementStatus" && method === "GET") {
      return sendSuccess(response, { modId: 123, unfinishedRequestStatus: null });
    }

    if (path === "/api/v1/mods/123/changeDraft" && method === "GET") {
      return sendSuccess(response, {
        modId: 123,
        currentMetadata: {
          tid: "0100ABCD1234EF56",
          gameName: "Mock Game",
          modName: "Old Name",
          modType: "Gameplay",
          description: "Old description",
          authorName: "Alice",
          authorLink: "https://example.com/alice",
          gameVersionMode: "specific",
          gameVersions: ["1.0.0"],
        },
        currentScreenshots: [{ screenshotId: 11, isCover: true, imageUrl: "https://example.com/1.png" }],
        currentFileSizeBytes: 1024,
        requiresReplacementFile: false,
        resubmissionRequest: null,
      });
    }

    if (method === "POST" && (path === "/api/v1/mods" || path.endsWith("UpdateRequests") || path.endsWith("resubmissionRequests"))) {
      if (request.headers["x-request-token"] !== token) return sendError(response, 403, "invalidRequestToken");
      return sendSuccess(response, { accepted: true, reviewToken: "a".repeat(64) });
    }

    if (method === "POST" && path === "/api/v1/mods/123/withdrawalRequests") {
      if (request.headers["x-request-token"] !== token) return sendError(response, 403, "invalidRequestToken");
      return sendSuccess(response, { withdrawn: true });
    }

    return sendError(response, 404, "resourceNotFound");
  });

  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: { TOMOD_BASE_URL: baseUrl, TOMOD_AUTO_LOGIN: "0" },
    cwd: process.cwd(),
    stderr: "inherit",
  });
  const mcp = new Client({ name: "tomod-smoke", version: "1.0.0" });

  try {
    await mcp.connect(transport);

    const { tools } = await mcp.listTools();
    const names = new Set(tools.map((tool) => tool.name));
    const expected = [
      "tomod_login",
      "tomod_logout",
      "tomod_session_status",
      "tomod_search_games",
      "tomod_get_game_mods",
      "tomod_list_mods",
      "tomod_get_mod",
      "tomod_get_mod_update_records",
      "tomod_list_mod_types",
      "tomod_lookup_title",
      "tomod_search_titles",
      "tomod_get_my_mod",
      "tomod_get_management_status",
      "tomod_get_change_draft",
      "tomod_list_my_requests",
      "tomod_upload_mod",
      "tomod_resubmit_mod",
      "tomod_update_mod_metadata",
      "tomod_update_mod_file",
      "tomod_withdraw_request",
    ];
    for (const name of expected) assert.ok(names.has(name), `missing tool ${name}`);
    assert.equal(names.size, expected.length);

    const call = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
      const result = await mcp.callTool({ name, arguments: args });
      const text = (result.content as Array<{ type: string; text?: string }>)
        .map((item) => (item.type === "text" ? (item.text ?? "") : ""))
        .join("\n");
      if (result.isError) throw new Error(`${name} failed: ${text}`);
      return text;
    };

    const beforeLogin = await call("tomod_session_status");
    assert.match(beforeLogin, /"loggedIn": false/);

    const loginResult = await call("tomod_login", { account: "tester", password: "secret" });
    assert.match(loginResult, /"loggedIn": true/);
    assert.doesNotMatch(loginResult, new RegExp(token));

    const afterLogin = await call("tomod_session_status");
    assert.match(afterLogin, /"loggedIn": true/);
    assert.match(afterLogin, /"nickname": "tester"/);

    const games = await call("tomod_search_games", { keyword: "mock" });
    assert.match(games, /Mock Game/);

    const title = await call("tomod_lookup_title", { tid: "0100abcd1234ef56" });
    assert.match(title, /"isKnown": true/);
    assert.match(title, /"tid": "0100ABCD1234EF56"/);

    const writeCount = (): number =>
      recorded.filter((entry) => entry.method !== "GET" && entry.path !== "/api/v1/web/sessions").length;

    const beforeDryRun = writeCount();
    const dryRun = await call("tomod_upload_mod", {
      tid: "0100ABCD1234EF56",
      modName: "First Mod",
      modType: "Gameplay",
      description: "A test mod",
      gameVersionMode: "universal",
      zipPath,
      screenshotPaths: [screenshotPath],
    });
    assert.match(dryRun, /"dryRun": true/);
    assert.equal(writeCount(), beforeDryRun, "dry run must not send writes");

    const uploadResult = await call("tomod_upload_mod", {
      tid: "0100ABCD1234EF56",
      modName: "First Mod",
      modType: "Gameplay",
      description: "A test mod",
      gameVersionMode: "universal",
      zipPath,
      screenshotPaths: [screenshotPath],
      confirm: true,
    });
    assert.match(uploadResult, /"submitted": true/);

    const uploadRequest = recorded.find((entry) => entry.method === "POST" && entry.path === "/api/v1/mods");
    assert.ok(uploadRequest, "upload request was not sent");
    assert.equal(uploadRequest.headers["x-request-token"], token);
    assert.match(uploadRequest.headers.cookie ?? "", /sid=abc123/);
    const uploadBody = uploadRequest.body.toString("latin1");
    assert.match(uploadBody, /name="metadata"/);
    assert.match(uploadBody, /name="modFile"/);
    assert.match(uploadBody, /name="screenshots"/);
    assert.match(uploadBody, /"gameVersionMode":"universal"/);

    const metadataUpdate = await call("tomod_update_mod_metadata", {
      modId: 123,
      requestReason: "update reason",
      modName: "New Name",
      confirm: true,
    });
    assert.match(metadataUpdate, /"submitted": true/);
    const metadataRequest = recorded.find(
      (entry) => entry.method === "POST" && entry.path === "/api/v1/mods/123/metadataUpdateRequests",
    );
    assert.ok(metadataRequest, "metadata update request was not sent");
    assert.equal(metadataRequest.headers["x-request-token"], token);
    const metadataBody = metadataRequest.body.toString("latin1");
    assert.match(metadataBody, /"requestReason":"update reason"/);
    assert.match(metadataBody, /"retainedScreenshotIds":\[11\]/);
    assert.match(metadataBody, /"coverScreenshotIndex":0/);
    assert.match(metadataBody, /"modName":"New Name"/);

    const beforeFileDryRun = writeCount();
    const fileDryRun = await call("tomod_update_mod_file", {
      modId: 123,
      requestReason: "new file",
      updateContent: "v2 fixes",
      zipPath,
    });
    assert.match(fileDryRun, /"dryRun": true/);
    assert.equal(writeCount(), beforeFileDryRun, "file dry run must not send writes");

    const fileUpdate = await call("tomod_update_mod_file", {
      modId: 123,
      requestReason: "new file",
      updateContent: "v2 fixes",
      zipPath,
      confirm: true,
    });
    assert.match(fileUpdate, /"submitted": true/);
    const fileRequest = recorded.find(
      (entry) => entry.method === "POST" && entry.path === "/api/v1/mods/123/fileUpdateRequests",
    );
    assert.ok(fileRequest, "file update request was not sent");
    assert.equal(fileRequest.headers["x-request-token"], token);
    const fileBody = fileRequest.body.toString("latin1");
    assert.match(fileBody, /name="metadata"/);
    assert.match(fileBody, /name="modFile"/);
    assert.match(fileBody, /"updateContent":"v2 fixes"/);

    const resubmit = await call("tomod_resubmit_mod", {
      modId: 123,
      reviewToken: "c".repeat(64),
      tid: "0100ABCD1234EF56",
      modName: "Resubmitted Mod",
      modType: "Gameplay",
      description: "Resubmitted description",
      gameVersionMode: "universal",
      zipPath,
      confirm: true,
    });
    assert.match(resubmit, /"submitted": true/);
    const resubmitRequest = recorded.find(
      (entry) => entry.method === "POST" && entry.path === "/api/v1/mods/123/resubmissionRequests",
    );
    assert.ok(resubmitRequest, "resubmission request was not sent");
    const resubmitBody = resubmitRequest.body.toString("latin1");
    assert.match(resubmitBody, new RegExp(`"reviewToken":"${"c".repeat(64)}"`));

    const withdraw = await call("tomod_withdraw_request", {
      modId: 123,
      reviewToken: "b".repeat(64),
      confirm: true,
    });
    assert.match(withdraw, /"withdrawn": true/);
    const withdrawRequest = recorded.find(
      (entry) => entry.method === "POST" && entry.path === "/api/v1/mods/123/withdrawalRequests",
    );
    assert.ok(withdrawRequest, "withdraw request was not sent");
    assert.deepEqual(JSON.parse(withdrawRequest.body.toString("utf8")), { reviewToken: "b".repeat(64) });

    await call("tomod_logout");
    const afterLogout = await call("tomod_session_status");
    assert.match(afterLogout, /"loggedIn": false/);

    console.log(`mock smoke tests passed (${expected.length} tools, ${recorded.length} HTTP requests)`);
  } finally {
    await mcp.close().catch(() => undefined);
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await rm(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
