# tomod-mcp

tomod.cn（Switch Mod）的 MCP 服务：登录、公开查询、上传 Mod、Mod 更新。

接口与字段来源见 [`docs/tomod-api-analysis.md`](docs/tomod-api-analysis.md)。分析阶段未登录、未上传、未调用写接口；本实现也是先用本地 mock 验证的。

## 要求

- Node.js >= 20
- 本机可用的 `zip` 命令仅测试脚本需要

## 安装与构建

```bash
npm install
npm run build
```

## 接入 MCP 客户端

本项目已在 NXModGold 根目录提供 `.mcp.json`（本地配置，已被 `.gitignore` 忽略），Claude Code 打开 NXModGold 时会自动加载 `tomod` 服务。

本部署已把凭据放在 `tools/tomod-mcp/.env`（`chmod 600`，已被本目录 `.gitignore` 忽略），`.mcp.json` 通过 `TOMOD_ENV_FILE` 指向它；首次需要登录的工具会自动登录。

手动注册：

```bash
claude mcp add tomod -- node /Users/mac/WorkSpace/AiWorkspace/NXModGold/tools/tomod-mcp/dist/index.js
```

通用 JSON 配置：

```json
{
  "mcpServers": {
    "tomod": {
      "command": "node",
      "args": ["/Users/mac/WorkSpace/AiWorkspace/NXModGold/tools/tomod-mcp/dist/index.js"],
      "env": {
        "TOMOD_BASE_URL": "https://tomod.cn",
        "TOMOD_ENV_FILE": "/Users/mac/WorkSpace/AiWorkspace/NXModGold/tools/tomod-mcp/.env"
      }
    }
  }
}
```

## 登录方式

三种方式：

1. **显式登录**：调用 `tomod_login`，传入账号密码。会话只存在 MCP 进程内存中，进程退出即失效。
2. **`.env` 自动登录**：在 `.env` 中配置账号密码（该文件已 gitignore）。没有会话时，第一个需要登录的工具会自动登录；`tomod_logout` 后本次进程不再自动登录，重启即可恢复。

   ```dotenv
   TOMOD_ACCOUNT=...
   TOMOD_PASSWORD=...
   ```

   服务会自动加载 `./.env` 或 MCP 包目录下的 `.env`；也可以用 `TOMOD_ENV_FILE=/path/to/.env` 指定；`TOMOD_AUTO_LOGIN=0` 关闭自动登录。
3. **注入已有会话**（适合不想把密码交给 MCP 的场景）：

   ```bash
   TOMOD_COOKIE='name=value; other=value' \
   TOMOD_REQUEST_TOKEN='...' \
   node dist/index.js
   ```

`requestToken` 来自登录响应或 `GET /api/v1/web/sessions/current`。若只有 Cookie，可先调用 `tomod_session_status` 让服务端刷新 token（前提是 Cookie 中带有当前会话）。

服务端会校验同源请求：MCP 客户端在每次请求时自动带上 `Origin` / `Referer`。缺少它们时登录会返回 403 `permissionDenied`（已实测）。

## 工具

### 会话

| 工具 | 说明 |
|---|---|
| `tomod_login` | 账号密码登录 |
| `tomod_session_status` | 检查/恢复会话，刷新 requestToken |
| `tomod_logout` | 注销并清空本地会话 |

### 公开查询（无需登录）

| 工具 | 对应接口 |
|---|---|
| `tomod_search_games` | `GET /api/v1/games` |
| `tomod_get_game_mods` | `GET /api/v1/games/{tid}/mods` |
| `tomod_list_mods` | `GET /api/v1/mods` |
| `tomod_get_mod` | `GET /api/v1/mods/{id}` |
| `tomod_get_mod_update_records` | `GET /api/v1/mods/{id}/updateRecords` |
| `tomod_list_mod_types` | `GET /api/v1/modTypes` |
| `tomod_lookup_title` | `GET /api/v1/gameLookups/{tid}` |
| `tomod_search_titles` | `GET /api/v1/gameLookups?keyword=` |

### 作者操作（需登录）

| 工具 | 对应接口 |
|---|---|
| `tomod_get_my_mod` | `GET /api/v1/users/current/mods/{id}` |
| `tomod_get_management_status` | `GET /api/v1/mods/{id}/managementStatus` |
| `tomod_get_change_draft` | `GET /api/v1/mods/{id}/changeDraft` |
| `tomod_list_my_requests` | `GET /api/v1/users/current/modReviewRequests` |
| `tomod_upload_mod` | `POST /api/v1/mods`（multipart） |
| `tomod_resubmit_mod` | `POST /api/v1/mods/{id}/resubmissionRequests` |
| `tomod_update_mod_metadata` | `POST /api/v1/mods/{id}/metadataUpdateRequests` |
| `tomod_update_mod_file` | `POST /api/v1/mods/{id}/fileUpdateRequests` |
| `tomod_withdraw_request` | `POST /api/v1/mods/{id}/withdrawalRequests` |

## 写操作的安全设计

- 所有写工具默认 **dry run**：只做字段/文件校验和状态检查，返回将要发送的 endpoint、metadata、文件摘要。
- 必须显式传 `confirm: true` 才真正发送。
- 写操作 **不会自动重试**。网络超时后用 `tomod_get_management_status` / `tomod_list_my_requests` 确认是否已提交。
- 上传/修改前会按站点前端规则预校验：
  - TID 16 位十六进制
  - zip ≤ 3.9 GiB、路径 ASCII、必须含 `romfs/exefs/cheats/exefs_patches/romfs.bin` 或 `.pchtxt`
  - 截图 ≤ 2 张、单张 ≤ 10 MiB、JPEG/PNG/WebP
  - 名称/描述/版本/修改原因/更新说明长度
- 不暴露管理员接口，也没有实现删除 Mod。
- MCP 自身不把密码、Cookie、`requestToken`、`reviewToken` 写入磁盘，日志中也不输出；若使用 `.env` 自动登录，密码由用户写入本地 `.env`（已 gitignore，建议 `chmod 600`）。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `TOMOD_BASE_URL` | `https://tomod.cn` | API 根地址 |
| `TOMOD_TIMEOUT_MS` | `30000` | 普通请求超时 |
| `TOMOD_UPLOAD_TIMEOUT_MS` | `1800000` | 上传超时（30 分钟） |
| `TOMOD_COOKIE` | 空 | 预注入 Cookie |
| `TOMOD_REQUEST_TOKEN` | 空 | 预注入 requestToken |
| `TOMOD_ACCOUNT` | 空 | 自动登录账号 |
| `TOMOD_PASSWORD` | 空 | 自动登录密码 |
| `TOMOD_ENV_FILE` | 空 | 指定 `.env` 路径 |
| `TOMOD_AUTO_LOGIN` | `1` | 设为 `0` 关闭自动登录 |

## 开发与测试

```bash
npm run typecheck
npm run test:validation   # 字段 / zip / 截图校验
npm run test:smoke        # 本地 mock 服务 + 真实 MCP stdio 全链路
npm run test:login        # 真实站点显式登录验证（需要 auth.env）
npm run test:env-login    # 真实站点 .env 自动登录验证
```

`test:smoke` 会启动一个本地 HTTP mock，覆盖登录、Cookie 会话、公开查询、上传 multipart、元数据修改、文件更新、重提、撤回、登出；不会访问 tomod.cn。

`test:login` 默认从当前目录的 `auth.env` 读取账号密码，也可以传路径：

```bash
npm run test:login -- /path/to/auth.env
```

支持 `TOMOD_ACCOUNT` / `TOMOD_PASSWORD`，或前两行分别是账号和密码。它会通过 MCP 服务真实登录，验证 Cookie 会话与鉴权读取，最后自动登出。`auth.env` 已在本目录 `.gitignore` 中，不要提交。

`test:env-login` 验证 `.env` 自动登录，默认用包目录下的 `.env`，也可传路径：

```bash
npm run test:env-login -- /path/to/.env
```

## 已知限制

- 真实站点已验证：登录、Cookie 会话恢复、鉴权读取、登出。上传、修改、撤回仍未做真实端到端验证；上传成功返回体与服务端额外校验未知。
- 单次 multipart 上传，没有分片/断点续传；超大文件受网络与 30 分钟超时影响。
- fetch 没有上传进度回调；需要进度可在后续改为流式/undici 自定义。
- `reviewToken`、审核状态机的边界（如 processing 中撤回）以服务端返回为准。
