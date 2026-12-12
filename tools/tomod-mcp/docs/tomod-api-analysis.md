# tomod.cn 登录 / 上传 Mod / Mod 更新 API 分析

> 分析对象：https://tomod.cn/ （Switch Mod 站）
> 分析日期：2026-10-24
> 分析方式：只读取首页与前端静态资源（Vite 打包的 JS/CSS），**未登录、未上传、未调用任何会改变状态的 API**。
> 2026-10-24 补充复核：公开只读接口 `GET /api/v1/games`、`/api/v1/mods`、`/api/v1/modTypes`、`/api/v1/mods/{id}`、`/api/v1/mods/{id}/updateRecords` 的响应与代码推断一致（仅 GET，无认证）。
> 文中“确认”= 前端代码中可直接读到；“推断”= 由调用方式反推，需实测确认。

---

## 0. 结论速览

1. 站点是 **Vue 3 + Vite 的 SPA**，前后端同源，所有业务接口统一在 `/api/v1` 下，直接 `fetch`，没有独立 API 域名。
2. 登录是**弹窗**（无 `/login` 路由）：`POST /api/v1/web/sessions`，JSON `{account, password}`，返回 `{user, requestToken}`，会话靠服务端下发的 Cookie（前端 `credentials: "include"`）。
3. 所有写操作都要求请求头 **`X-Request-Token`**（值来自登录/当前会话接口返回的 `requestToken`），这是站点的 CSRF 防护。
4. 上传 Mod 是**直接 multipart/form-data POST**（不是预签名直传 OSS）：`POST /api/v1/mods`，字段为 `metadata`(JSON 字符串) + `modFile`(zip) + `screenshots`(图片)。
5. Mod 更新有两条路径：
   - 只改元数据/截图：`POST /api/v1/mods/{modId}/metadataUpdateRequests`
   - 换文件（新版本）：`POST /api/v1/mods/{modId}/fileUpdateRequests`
   两者都是同一套 multipart 结构，请求前先读 `GET /api/v1/mods/{modId}/changeDraft`。
6. 被拒绝/撤回的投稿可用 `POST /api/v1/mods/{modId}/resubmissionRequests` 重新提交；待审稿件可用 `POST /api/v1/mods/{modId}/withdrawalRequests` 撤回。
7. 做 MCP 时最关键的三件事：**Cookie 罐 + requestToken 生命周期**、**本地文件路径转 multipart**、**写操作必须做确认/防重复提交**。

---

## 1. 站点与前端结构

- 首页只有 1.4 KB 的 SPA 壳，入口 `/assets/index-DetW7Bon.js`，路由懒加载 chunk。
- 后端：`nginx/1.24.0 (Ubuntu)`，同源反向代理。
- 相关前端路由：
  - `/upload` → `ModUploadPage`（mode=`publish`）
  - `/mods/:modId` → `ModDetailPage`
  - `/mods/:modId/change` → `ModChangePage`（mode=`change`）
  - `/accountRecovery` → 密保找回
  - 登录：无路由，`LoginDialog` 全局弹窗
- 上传/修改共用组件 `ModSubmissionForm`，逻辑完全在前端 bundle 内，因此接口与字段可完整还原。

### 1.1 通用请求约定

```text
Base URL : https://tomod.cn          （同源，无 CORS）
API 前缀 : /api/v1
Cookie   : 服务端下发，前端 fetch credentials: "include"
Accept   : application/json
写操作   : 额外头 X-Request-Token: <requestToken>
```

### 1.2 统一响应包络（确认）

成功：

```json
{ "success": true, "data": { } }
```

失败（HTTP 非 2xx 或业务失败）：

```json
{
  "success": false,
  "errorCode": "invalidCredentials",
  "parameters": { },
  "fieldErrors": { "account": ["accountRequired"] }
}
```

前端封装：先 `await res.json()`，`success !== true` 就抛 `ApiError(status, body)`；只有 `success === true` 时才返回 `body.data`。因此 MCP 端不要只看 HTTP 状态码。

常见 `errorCode`（从前端 i18n 与分支逻辑确认）：

| errorCode | 含义 |
|---|---|
| `authenticationRequired` / `invalidSession` | 未登录 / 会话失效 |
| `invalidRequestToken` | 写操作 token 缺失或过期 |
| `invalidCredentials` | 账号或密码错误 |
| `loginRateLimited` | 登录过于频繁 |
| `accountBannedPermanent` / `accountBannedTemporary` | 账号封禁 |
| `permissionDenied` | 无权限 |
| `resourceNotFound` | 资源不存在 |
| `validationFailed` | 表单校验失败（配合 `fieldErrors`） |
| `invalidCursor` | 分页游标失效 |
| `accountBannedTemporary` 附带 `parameters.remainingDays` | 临时封禁剩余天数 |

通用字段错误键（`fieldErrors`）：`account`、`password`、`requestReason`、`updateContent`、`tid`、`gameName`、`modName`、`modType`、`description`、`authorName`、`authorLink`、`gameVersions`、`screenshots`/`newScreenshots`、`modFile` 等。

### 1.3 分页约定（确认）

列表接口统一：

```text
GET ...?cursor=<opaque>&keyword=...&sortBy=...
→ data: { items: [...], nextCursor: "<string|null>", hasMore: true|false, total?: number }
```

`cursor` 是不透明字符串，`null` 表示第一页。

---

## 2. 登录与会话

### 2.1 接口清单

| 功能 | 方法 & 路径 | 认证 | 请求体/参数 | 返回 `data` |
|---|---|---|---|---|
| 登录 | `POST /api/v1/web/sessions` | 否 | `{ "account": "...", "password": "..." }` | `{ user, requestToken }` |
| 当前会话 | `GET /api/v1/web/sessions/current` | Cookie | — | `{ user, requestToken }` |
| 退出登录 | `DELETE /api/v1/web/sessions/current` | Cookie + `X-Request-Token` | — | 空 |
| 修改密码 | `PATCH /api/v1/users/current/password` | Cookie + `X-Request-Token` | `{ currentPassword, newPassword, confirmNewPassword }` | 空/用户 |
| 找回-取密保问题 | `POST /api/v1/accountRecovery/securityQuestion` | 否 | `{ account }` | 密保问题 |
| 找回-验答案 | `POST /api/v1/accountRecovery/securityAnswers` | 否 | `{ account, securityQuestionId, securityAnswer }` | 通过凭证 |
| 找回-重置密码 | `POST /api/v1/accountRecovery/passwordResets` | 否 | `{ account, securityQuestionId, securityAnswer, newPassword, confirmNewPassword }` | 空 |

登录请求细节（确认）：

```http
POST /api/v1/web/sessions
Content-Type: application/json
Accept: application/json
Origin: https://tomod.cn
Referer: https://tomod.cn/

{"account":"...","password":"..."}
```

> 2026-10-24 实测：缺少 `Origin` / `Referer` 时登录返回 **403 `permissionDenied`**；带上同源 `Origin` + `Referer` 后登录成功，返回 `user` + `requestToken`，且 Cookie 可被 `GET /web/sessions/current` 恢复。非浏览器客户端需要自行补这两个头。

```json
{
  "success": true,
  "data": {
    "user": { "userId": 1, "nickname": "...", "identity": "administrator|user" },
    "requestToken": "…"
  }
}
```

`user` 字段在前端只用到 `userId`、`nickname`、`identity`。公开 Mod 详情中普通用户为 `identity: "normal"`，管理员为 `"administrator"`（后者来自前端权限判断）。

### 2.2 前端登录行为（确认）

- 账号输入框实时过滤 `[^A-Za-z0-9]`，**最长 20**；密码最长 **32**。
- 只会把**账号**写入 `localStorage["switchModLastLoginAccount"]`；密码、`requestToken`、Cookie 都不落 localStorage。
- `requestToken` 只存在 Pinia 内存；刷新页面后通过 `GET /api/v1/web/sessions/current` 重新获取。
- 任意接口返回 401 → 清空本地会话并弹登录框（提示“登录状态已失效”）。
- 登录错误处理：`invalidCredentials` 同时标红账号/密码；`accountBannedPermanent/Temporary`、`loginRateLimited` 显示顶部提示。
- Cookie 名称、HttpOnly/SameSite 等属性**未在 JS 中出现**（说明大概率不是 JS 可读的 Cookie），需实测响应头确认。

### 2.3 MCP 侧要点

- 必须维护 **Cookie 罐**（`Set-Cookie` → 后续 `Cookie` 头）。
- 登录成功后缓存 `requestToken`；每个写操作带上 `X-Request-Token`。
- 进程重启后，若 Cookie 仍有效，可调 `GET /web/sessions/current` 恢复 `requestToken`，无需保存密码。
- 建议支持“外部注入 Cookie + token”模式，避免 MCP 进程保存账号密码。
- `requestToken` 失效（`invalidRequestToken`）时重新调用 `/web/sessions/current` 刷新一次，再重试当前写操作；401 则要求重新登录。

---

## 3. 上传 Mod（发布投稿）

### 3.1 前置接口

| 功能 | 方法 & 路径 | 返回 |
|---|---|---|
| 游戏标题查询 | `GET /api/v1/gameLookups/{tid}` | `{ tid, isKnown, gameName, coverImageUrl }` |
| 关键词搜游戏 | `GET /api/v1/gameLookups?keyword=...&cursor=...` | `{ items, nextCursor, hasMore }` |
| Mod 类型 | `GET /api/v1/modTypes` | `{ items: [{ modType, ... }] }` |
| 游戏版本候选 | 由游戏详情/Mod 列表的 `gameVersion` 聚合 | 字符串数组 |

TID 规则（确认）：

- 必须是 **16 位十六进制大写**：`^[0-9A-F]{16}$`。
- Switch 正式 Title ID 形如 `0100` + 12 位十六进制：`^0100[0-9A-F]{12}$`。
- 输入会去除非十六进制字符、转大写、截断到 16 位。
- `isKnown=false` 时必须手填 `gameName`。

### 3.2 上传接口（确认）

```http
POST /api/v1/mods
Accept: application/json
X-Request-Token: <requestToken>
Cookie: <session>
Content-Type: multipart/form-data; boundary=...

metadata      = <JSON 字符串>
modFile       = <zip 二进制>
screenshots   = <图片文件>   // 0..2 个，同名字段重复
```

`metadata` JSON：

```json
{
  "tid": "0100XXXXXXXXXXXX",
  "gameName": null,                  // isKnown=true 时传 null；未知游戏传用户输入
  "modName": "…",                    // 必填，≤64
  "description": "…",                // 必填，≤2000
  "modType": "…",                    // 必填，来自 /modTypes
  "authorName": null,                // 可选，≤64
  "authorLink": null,                // 可选，URL，≤2048
  "gameVersionMode": "universal|specific|unknown",
  "gameVersions": ["1.0.0"],         // specific 时 ≥1 个，每个 ≤32
  "coverScreenshotIndex": 0          // 封面在 screenshots 数组中的下标；无封面传 null
}
```

字段校验（前端，确认）：

| 字段 | 规则 |
|---|---|
| `modName` | 必填，≤ 64 |
| `description` | 必填，≤ 2000 |
| `authorName` | 可选，≤ 64 |
| `authorLink` | 可选，合法 URL，≤ 2048 |
| `gameName` | 未知游戏时必填，≤ 256 |
| `gameVersions` | `universal` 时忽略；`specific` 时至少 1 个；每个匹配 `^[A-Za-z0-9.-]+$`，≤ 32 |
| 截图数量 | 最多 2 张 |

### 3.3 文件校验（前端，确认）

Zip：

- 最大 **4,187,593,113 字节**（约 3.9 GiB）。
- 不支持 ZIP 加密/高版本：entry version 低 8 位 ≤ 63。
- 文件路径必须是 **ASCII**。
- 压缩包内**必须包含**以下任一项（任意层级路径段）：
  - 目录/文件名段：`romfs`、`exefs`、`cheats`、`exefs_patches`、`romfs.bin`
  - 或以 `.pchtxt` 结尾的文件
- 否则报 `zipFeatureRequired`。

截图：

- 单张 ≤ **10 MiB**。
- 仅支持 **JPEG / PNG / WebP**（按文件头 magic 判断）。
- 前端会读图片尺寸，仅用于预览/封面，未必上传给后端。

### 3.4 上传过程与返回（确认部分）

- 前端使用 **XMLHttpRequest** 直接 POST（只为了拿 `upload.progress` 事件），带 `withCredentials = true`。
- 传输完成后 UI 进入“校验中”，等服务端返回；取消上传调用 `xhr.abort()`（后端是否落草稿未确认）。
- 成功返回的 `data` 前端**未读取任何字段**（只当作成功标志），只在本地显示“已提交，等待审核”。
- 提交成功后跳转个人中心 `?tab=applications`（被撤回后重提的情况）。
- 401 时清空会话并弹登录框。
- 响应 HTTP 状态码**未在代码中判断**，只看 `success` 字段。

> 推断：该接口是同步接收 + 服务端落库/入审核队列；返回体可能是审核请求对象（`reviewToken`、`status` 等），但无法从前端确认。

### 3.5 重新提交（被拒/撤回后）

```http
POST /api/v1/mods/{modId}/resubmissionRequests
（multipart 结构同上）
```

与新品上传的差异（确认）：

- URL 带原 `modId`。
- `metadata` 额外可带：
  - `reviewToken`：原审核请求 token（64 位小写 hex）
  - `reusedScreenshotIds`：复用原申请中已上传截图的 ID 数组
- 前端在“重新提交”页复用 `ModSubmissionForm`，通过 `?resubmitModId=` 进入，并从 `GET /api/v1/users/current/mods/{modId}` 读取原始申请。

---

## 4. Mod 更新（作者修改已发布内容 / 更新版本）

“更新”在站点里分为三块：**修改申请（change）**、**更新记录（changelog）**、**审核状态跟踪**。

### 4.1 更新前状态检查

| 功能 | 方法 & 路径 | 返回 |
|---|---|---|
| 管理状态 | `GET /api/v1/mods/{modId}/managementStatus` | `{ modId, unfinishedRequestStatus: null\|"pending"\|"processing" }` |
| 我的 Mod 详情 | `GET /api/v1/users/current/mods/{modId}` | 含 `publicationStatus`、`latestRequest`、`reviewToken` 等 |
| 我的审核请求 | `GET /api/v1/users/current/modReviewRequests?status=&keyword=&cursor=` | 分页审核请求列表 |
| 公开更新记录 | `GET /api/v1/mods/{modId}/updateRecords?cursor=` | `{ items:[{publishedAt, updateContent}], nextCursor, hasMore }` |

前端进入 `/mods/{modId}/change` 前先调 `managementStatus`：

- `unfinishedRequestStatus === null` → 允许进入修改页。
- `pending` / `processing` → 阻止并提示“已有修改申请待处理/处理中”。

`publicationStatus` 在“重新提交”逻辑中被用于判断 `rejected` / `withdrawn`。

### 4.2 读取修改草稿（确认）

```http
GET /api/v1/mods/{modId}/changeDraft
GET /api/v1/mods/{modId}/changeDraft?reviewToken=<64hex>   // 重提场景
```

返回 `data`（字段由前端使用反推）：

```json
{
  "modId": 123,
  "currentMetadata": {
    "tid": "0100XXXXXXXXXXXX",
    "gameName": "...",
    "modName": "...",
    "modType": "...",
    "description": "...",
    "authorName": "...",
    "authorLink": "...",
    "gameVersionMode": "universal|specific",
    "gameVersions": ["1.0.0"]
  },
  "currentScreenshots": [
    { "screenshotId": 1, "isCover": true, "imageUrl": "..." }
  ],
  "currentFileSizeBytes": 123456,
  "requiresReplacementFile": false,
  "resubmissionRequest": null
}
```

- `requiresReplacementFile=true` 时，本次修改必须重新上传 zip。
- 带 `reviewToken` 时，`resubmissionRequest` 给出被拒申请的 `proposedMetadata` / `proposedScreenshots` / `requestReason`。

### 4.3 提交修改（确认）

根据是否选择新 zip 走不同 URL，**multipart 结构相同**：

```http
POST /api/v1/mods/{modId}/metadataUpdateRequests   // 不换文件
POST /api/v1/mods/{modId}/fileUpdateRequests       // 换新文件，必须带 modFile
Accept: application/json
X-Request-Token: <requestToken>
Content-Type: multipart/form-data

metadata        = <JSON 字符串>
modFile         = <zip>        // 仅 fileUpdateRequests
newScreenshots  = <图片文件>   // 仅新增截图，字段名与发布时不同
```

`metadata` JSON（确认）：

```json
{
  "tid": "0100XXXXXXXXXXXX",
  "gameName": null,                        // 修改时固定 null，不允许改游戏
  "modName": "…",
  "description": "…",
  "modType": "…",
  "authorName": null,
  "authorLink": null,
  "gameVersionMode": "universal|specific",
  "gameVersions": ["1.0.0"],
  "coverScreenshotIndex": 0,               // 索引基于“保留截图 + 新截图”的合并顺序
  "requestReason": "修改原因",              // 必填，1..200 字符
  "retainedScreenshotIds": [1, 2],          // 保留的现有截图 ID（按最终顺序）
  "reusedScreenshotIds": [3],               // 重提时复用原申请截图；普通修改通常为空
  "updateContent": "本次更新说明"            // 仅 fileUpdateRequests，1..100 字符
}
```

行为细节（确认）：

- `tid` / `gameName` 在修改流程中不可变更（`tid` 取自草稿，`gameName` 固定 `null`）。
- `requestReason` 由提交前的确认弹窗输入，1–200 字符。
- 选择新 zip 时，UI 强制要求填写 `updateContent`（1–100 字符），作为更新说明。
- 保留截图 + 新增截图合并后总数最多 2 张；`coverScreenshotIndex` 指向“保留截图在前、新截图在后”的合并列表。
- `requiresReplacementFile=true` 时，不传 `modFile` 无法提交。
- 提交成功后若为“重提”会跳到个人中心；普通修改显示“已提交，等待审核”。
- 401 处理同上。

### 4.4 撤回待审申请（确认）

```http
POST /api/v1/mods/{modId}/withdrawalRequests
Content-Type: application/json
X-Request-Token: <requestToken>

{"reviewToken":"<64hex>"}
```

- 仅 `status === "pending"` 的申请可撤回。
- 前端有二次确认弹窗，并要求勾选确认。
- 撤回后该申请可走 `resubmissionRequests` 重新提交。

### 4.5 更新记录（changelog，确认）

公开详情页展示：

```http
GET /api/v1/mods/{modId}/updateRecords?cursor=<opaque>
→ { items: [{ publishedAt, internalVersionNumber, updateContent }], total, nextCursor, hasMore }
```

对应每次“换文件”时填写的 `updateContent`。只改元数据不会产生更新记录（推断）。

### 4.6 修改流程时序（前端实际行为）

```text
作者打开 Mod 详情
  → GET /api/v1/mods/{modId}/managementStatus
  → 无未完成申请 → 进入 /mods/{modId}/change
  → GET /api/v1/mods/{modId}/changeDraft
  → 编辑元数据 / 截图 / 可选新 zip
  → 输入 requestReason（1..200）
  → POST metadataUpdateRequests 或 fileUpdateRequests (multipart)
  → 成功后 GET /api/v1/users/current/modReviewRequests 查看进度
```

---

## 5. 给 MCP 的设计建议

### 5.1 建议架构

```text
MCP server (Node 20+ / TypeScript, stdio)
├─ TomodClient
│  ├─ CookieJar          // Set-Cookie / Cookie
│  ├─ requestToken       // 登录或 /sessions/current 获取
│  ├─ request()          // 统一解包 {success,data} / ApiError
│  └─ upload()           // multipart，本地文件流式读取
├─ Validation            // 本地预校验（zip/截图/字段），减少无效上传
└─ Tools / Resources
```

依赖建议：`@modelcontextprotocol/sdk`、`zod`、`undici`（`FormData`/`Blob`/`openAsBlob`）、`tough-cookie` 或自写 cookie jar。

### 5.2 工具清单（建议）

只读（无需登录）：

| Tool | 说明 |
|---|---|
| `tomod_search_games` | `GET /games?sortBy&keyword&cursor` |
| `tomod_get_game_mods` | `GET /games/{tid}/mods?sortBy&keyword&gameVersion&modType&cursor` |
| `tomod_list_mods` | `GET /mods?sortBy&keyword&modType&cursor` |
| `tomod_get_mod` | `GET /mods/{id}` |
| `tomod_get_mod_update_records` | `GET /mods/{id}/updateRecords?cursor` |
| `tomod_list_mod_types` | `GET /modTypes` |
| `tomod_lookup_title` | `GET /gameLookups/{tid}` |
| `tomod_search_titles` | `GET /gameLookups?keyword&cursor` |

会话：

| Tool | 说明 |
|---|---|
| `tomod_login` | `account` + `password`；返回 `user` 摘要，**不返回** cookie/token |
| `tomod_logout` | 调 DELETE；清理内存会话 |
| `tomod_session_status` | 调 `/web/sessions/current` |

作者（需登录）：

| Tool | 说明 |
|---|---|
| `tomod_get_my_mod` | `GET /users/current/mods/{id}` |
| `tomod_get_management_status` | `GET /mods/{id}/managementStatus` |
| `tomod_get_change_draft` | `GET /mods/{id}/changeDraft[?reviewToken]` |
| `tomod_list_my_requests` | `GET /users/current/modReviewRequests` |
| `tomod_upload_mod` | 发布：本地 `zipPath` + 可选 `screenshotPaths` |
| `tomod_update_mod_metadata` | 仅元数据/截图修改 |
| `tomod_update_mod_file` | 新 zip + `updateContent` |
| `tomod_withdraw_request` | 撤回 pending 申请 |
| `tomod_resubmit_mod` | 被拒/撤回后重提 |

危险/高影响（建议默认关闭或二次确认）：

- `tomod_delete_mod`（`DELETE /api/v1/mods/{id}`，需 `deletionReason` + token）
- 管理员接口（`/api/v1/admin/**`）一律不暴露。

### 5.3 参数设计要点

- **不要用 base64 传大文件**；工具参数接收**本地绝对路径**，服务端读取并做 `stat`、大小与 zip 结构校验。
- 上传工具增加 `dryRun: true`：只做本地校验 + `managementStatus` / `changeDraft` 检查，不发起 POST。
- 写工具必须显式 `confirm: true` 或由 MCP 客户端走 elicitation；默认拒绝执行。
- 发布前先调 `lookup_title` 校验 `isKnown`，未知游戏要求显式 `gameName`。
- 修改前先调 `managementStatus`，非 `null` 直接返回可读错误，避免无效请求。
- 文件上传建议 `fs.openAsBlob(path)` 流式发送，避免 3.9 GiB 文件进内存。

### 5.4 会话与错误处理

```text
login → 保存 cookie + requestToken
请求写接口 → 带 Cookie + X-Request-Token
├─ 401 / invalidSession      → 清会话，提示重新登录
├─ invalidRequestToken       → GET /sessions/current 刷新 token，重试一次
├─ validationFailed          → 返回 fieldErrors（中文映射可选）
├─ loginRateLimited / 429    → 指数退避，不自动重试登录
└─ 网络错误 / 超时            → 写操作不要自动重试（可能已提交）
```

- 写操作（上传/修改/撤回/重提）**禁止自动重试**；重试前先用 `managementStatus` / `modReviewRequests` 确认是否已产生申请。
- 日志中脱敏 `password`、`Cookie`、`X-Request-Token`、`reviewToken`。
- `requestToken` 不要写入磁盘；如需持久化会话，优先系统钥匙串。

### 5.5 本地预校验（直接复用站点规则）

- TID：`^[0-9A-F]{16}$`，正式游戏 `^0100[0-9A-F]{12}$`
- zip ≤ 4,187,593,113 B；路径全 ASCII；必须含 `romfs`/`exefs`/`cheats`/`exefs_patches`/`romfs.bin` 或 `.pchtxt`
- 截图 ≤ 2 张、单张 ≤ 10 MiB、JPEG/PNG/WebP
- `modName` ≤ 64、`description` ≤ 2000、`authorName` ≤ 64、`authorLink` ≤ 2048
- `gameVersions` 每项 `^[A-Za-z0-9.-]+$`、≤ 32
- `requestReason` 1–200、`updateContent` 1–100

---

## 6. 未确认项与风险

未实测（本次严格遵守“不登录、不上传、不打重要接口”）：

| 项 | 说明 |
|---|---|
| 会话 Cookie 名称与属性 | JS 不读取，推测 HttpOnly；登录/会话恢复已实测通过，但具体 Cookie 名与属性未记录 |
| 登录/上传的精确 HTTP 状态码 | 前端只看 `success`；201/200/409 等未知 |
| 上传成功返回体结构 | 前端未使用，无法确认 |
| 服务端校验强度 | 前端校验不代表后端；zip/截图规则可能更严 |
| CSRF/Origin 校验 | 目前只看到 `X-Request-Token`；是否校验 `Origin`/`Referer` 未知 |
| 限流阈值 | 只看到 `loginRateLimited`、`commentRateLimited`、`downloadRateLimited` |
| 上传是否可分片/断点续传 | 代码为单次 XHR multipart，无分片逻辑 |
| 撤回/重提的精确状态机 | 仅确认 `pending` 可撤回、`rejected/withdrawn` 可重提 |

2026-10-24 已完成的真实验证：使用测试账号登录成功，`GET /web/sessions/current` 恢复会话成功，`GET /users/current/modReviewRequests` 鉴权读取成功，登出成功。上传与修改仍未实测。

建议的安全验证顺序（拿到测试账号后）：

1. `POST /web/sessions` 登录，记录 `Set-Cookie` 与 `requestToken`（不记录密码）。
2. `GET /web/sessions/current` 验证会话恢复。
3. `GET /gameLookups/{tid}`、`GET /modTypes` 验证只读链路。
4. 用 1 个小 zip + 1 张截图，在**测试账号**下走一次完整发布。
5. 用该稿件走一次“仅元数据修改”，观察 `managementStatus` 与 `modReviewRequests`。
6. 验证 401 / `invalidRequestToken` 的恢复路径。

合规提醒：自动化上传/修改属于对第三方站点的写操作，需账号所有者授权，并遵守站点条款；MCP 默认应把写工具放在显式确认之后。
