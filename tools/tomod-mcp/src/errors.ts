export interface ApiErrorBody {
  success?: false;
  errorCode?: string;
  parameters?: Record<string, unknown>;
  fieldErrors?: Record<string, string[]>;
}

export class TomodApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
    readonly path: string,
  ) {
    super(body.errorCode ?? `http_${status}`);
    this.name = "TomodApiError";
  }

  get code(): string {
    return this.body.errorCode ?? `http_${this.status}`;
  }
}

export class ValidationError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = "ValidationError";
  }
}

export class SessionRequiredError extends Error {
  constructor(message = "需要先登录：请调用 tomod_login，或通过 TOMOD_COOKIE + TOMOD_REQUEST_TOKEN 注入会话。") {
    super(message);
    this.name = "SessionRequiredError";
  }
}

const API_ERROR_MESSAGES: Record<string, string> = {
  authenticationRequired: "请先登录",
  invalidSession: "会话无效或已经失效",
  invalidRequestToken: "请求验证令牌无效或已过期",
  invalidCredentials: "账号或密码错误",
  loginRateLimited: "登录过于频繁，请稍后重试",
  accountBannedPermanent: "账号已被永久封禁",
  accountBannedTemporary: "账号已被封禁",
  permissionDenied: "当前用户没有权限执行此操作",
  resourceNotFound: "请求的内容不存在",
  validationFailed: "提交内容存在错误",
  invalidCursor: "分页游标无效",
  methodNotAllowed: "请求方式不被支持",
  httpError: "请求无法完成",
  aiReviewNotConfigured: "AI 审核配置不可用",
  modOwnershipRequired: "只有 Mod 所有者可以执行此操作",
};

const FIELD_ERROR_MESSAGES: Record<string, string> = {
  accountRequired: "请输入账号",
  passwordRequired: "请输入密码",
  invalidValue: "字段值无效",
  requestReasonRequired: "请填写修改原因",
  updateContentRequired: "请填写本次更新说明",
  modNameRequired: "请填写 Mod 名称",
  modDescriptionRequired: "请填写 Mod 描述",
  gameVersionRequired: "请至少添加一个游戏版本",
  unknownGameNameRequired: "未知游戏需要填写游戏名称",
  modFileRequired: "请选择 Mod 压缩包",
  screenshotInvalid: "截图格式无效",
  screenshotFormat: "截图仅支持 JPEG/PNG/WebP",
  screenshotSizeLimit: "截图不能超过 10 MiB",
  zipSizeInvalid: "压缩包超过大小限制",
  zipFeatureRequired: "压缩包必须包含 romfs/exefs/cheats/exefs_patches/romfs.bin 或 .pchtxt",
  zipPathNotAscii: "压缩包内文件与路径仅支持 ASCII 英文",
  unsupportedZipVersion: "压缩包版本过高，请更换打包工具",
  invalidZipFormat: "压缩包格式异常，请重新打包",
};

export function formatError(error: unknown): string {
  if (error instanceof ValidationError) {
    return `参数校验失败 [${error.field}]：${error.message}`;
  }
  if (error instanceof SessionRequiredError) {
    return error.message;
  }
  if (error instanceof TomodApiError) {
    const message = API_ERROR_MESSAGES[error.code];
    const lines = [`tomod API 错误 (HTTP ${error.status}) ${error.code}${message ? `：${message}` : ""}`, `请求：${error.path}`];
    if (error.body.parameters && Object.keys(error.body.parameters).length > 0) {
      lines.push(`参数：${JSON.stringify(error.body.parameters)}`);
    }
    if (error.body.fieldErrors && Object.keys(error.body.fieldErrors).length > 0) {
      const fields = Object.entries(error.body.fieldErrors).map(([field, codes]) => {
        const readable = codes.map((code) => FIELD_ERROR_MESSAGES[code] ?? code).join("；");
        return `  ${field}: ${readable}`;
      });
      lines.push("字段错误：", ...fields);
    }
    return lines.join("\n");
  }
  if (error instanceof Error) {
    return `请求失败：${error.message}`;
  }
  return `请求失败：${String(error)}`;
}
