# Design

## Context

动机与问题背景见 [proposal.md](proposal.md)。当前系统实现 constraints 如下：

- `packages/contracts/src/index.ts` 是前后端共享纯类型与金额工具的唯一公开入口。
- `apps/api/src/app.ts` 配置了 `setGlobalPrefix('api')` 与全局 `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`，未挂载自定义异常过滤器，由 NestJS 默认 `BaseExceptionFilter` 兜底。
- `apps/api/src/telemetry/http.ts` 仅在设置 `HARNESS_INSTANCE_ID` 时挂载，负责生成或校验 `x-request-id`（`/^[a-z0-9_-]{1,64}$/i`）并输出结构化完成日志；普通开发/生产模式下没有 `x-request-id`。
- `apps/api/src/telemetry/logger.ts` 已提供 `JsonLogger` 与 `safeMessage()` 脱敏函数；`scripts/harness/policy.mjs` 禁止在 `apps/api/src/`（除 `cli.ts`）直接使用 `console`。
- `apps/web/src/api.ts` 在 `!response.ok` 时读取 `body.message`（兼容字符串和字符串数组）并抛出普通 `Error`。

## Goals / Non-Goals

**Goals:**

- 在不改变任何 `2xx` 成功响应及现有真实 HTTP 状态码语义的前提下，统一所有 `/api/*` 错误响应体结构。
- 在共享契约包导出 `ApiErrorCode` 与 `ApiErrorResponse`，作为多端调用方与后端的单一类型真源。
- 所有运行模式（含非 Harness 模式）统一透传并关联 `x-request-id` → `ApiErrorResponse.requestId` → `JsonLogger` 日志。
- 前端解析并保留结构化错误字段，同时保持既有页面错误提示与测试行为零回归。

**Non-Goals:**

- 不修改数据库表结构、迁移脚本或各业务 Service 的既有成功流程。
- 不将 `4xx`/`5xx` 包装成 `HTTP 200`。
- 不在本次提前拆解细粒度业务错误码（如 `ORDER_STATUS_CONFLICT`、`FOOD_UNAVAILABLE`），后续由具体调用方按分支需求增量扩码。
- 不覆盖 Express 最外层 Middleware 抛出的异常（`requestIdMiddleware` 保持纯同步极简、不抛错）。

## Decisions

### 1. 共享错误契约（`packages/contracts/src/index.ts`）

导出精简通用的错误码联合类型与响应接口：

- `ApiErrorCode`：`'VALIDATION_ERROR' | 'BAD_REQUEST' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'PAYLOAD_TOO_LARGE' | 'TOO_MANY_REQUESTS' | 'INTERNAL_ERROR'`
- `ApiErrorResponse`：`{ statusCode: number; code: ApiErrorCode; message: string; details?: string[]; requestId: string; timestamp: string }`

**取舍**：采用精简通用码集而非一次穷举全部业务码，既锁定多端依赖的响应骨架，又避免设计未被消费的冗余枚举。`details` 仅在有校验明细时输出，避免常规错误响应携带空数组噪音。

### 2. 全环境请求标识中间件（`apps/api/src/common/request-id.middleware.ts`）

- 提取并校验请求头 `x-request-id`（规则沿用现有 `/^[a-z0-9_-]{1,64}$/i`）；合法则透传，缺失或非法则使用 `randomUUID()` 新建。
- 将最终 `requestId` 写入请求扩展字段与 `response.setHeader('x-request-id', requestId)`。
- 在 `apps/api/src/app.ts` 中无条件挂载于 `harnessHttp` 之前。
- 调整 `apps/api/src/telemetry/http.ts` 优先复用请求上已挂载的 `requestId`，不再在 Harness 模式下重复生成，确保响应头、错误响应体、完成日志和异常日志里的 `requestId` 完全一致。

**替代方案**：仅在 `AllExceptionsFilter` 里按需生成 `requestId`。放弃原因：成功响应与中间件完成日志无法共享同一 ID，且 Harness 模式下会与 `harnessHttp` 冲突。

### 3. 全局异常过滤器（`apps/api/src/common/all-exceptions.filter.ts`）

- 使用 `@Catch()` 实现 `ExceptionFilter`，并在 `AppModule.register()` 的 `providers` 中以 `{ provide: APP_FILTER, useClass: AllExceptionsFilter }` 注册（而非 `app.useGlobalFilters(new ...)`）。
  - **理由**：通过 `APP_FILTER` 纳入 NestJS IoC 容器管理，符合模块装配规范，后续如需注入配置或服务无需改动启动入口。
- 日志记录统一调用 `JsonLogger('异常')` 与 `safeMessage()`（遵守 `scripts/harness/policy.mjs` 禁止 `console` 的门禁与 `docs/SECURITY.md` 隐私边界）：
  - `status >= 500` 记录 `error` 级别结构化事件，携带 `requestId`、`method`、`route`（仅记录去参数模板或路径不含查询串、不记录请求正文与订单备注）、`statusCode` 与脱敏异常摘要 `safeMessage(exception)`；
  - `4xx` 不刷错误堆栈日志，保持日志信噪比。
- 异常映射规则：
  - 若 `exception` 为 `HttpException`，读取 `status = exception.getStatus()` 与 `payload = exception.getResponse()`：
    - 若 `payload` 为对象且 `Array.isArray(payload.message)`（如全局 `ValidationPipe` 校验失败）：过滤非空字符串组成 `details`，`code = 'VALIDATION_ERROR'`，`message = details.length === 1 ? details[0] : '请求参数校验失败'`。
    - 若 `payload` 为对象且含字符串 `code` 且属于已知 `ApiErrorCode`：优先保留该 `code`，`message` 取字符串。
    - 否则按 `status` 映射默认 `code`：`400` → `BAD_REQUEST`（可识别管道校验场景如 `ValidationPipe` / `ParseUUIDPipe` 时可归为 `VALIDATION_ERROR`；若 `ParseUUIDPipe` 抛出 `BadRequestException` 且 `payload.message` 为单个字符串且包含 `uuid` 提示，统一归为 `VALIDATION_ERROR`），`401` → `UNAUTHORIZED`，`403` → `FORBIDDEN`，`404` → `NOT_FOUND`，`409` → `CONFLICT`，`413` → `PAYLOAD_TOO_LARGE`，`429` → `TOO_MANY_REQUESTS`，其余 `>= 500` → `INTERNAL_ERROR`。
    - 对 `status >= 500` 的 `HttpException` 同样强制返回通用文案 `'服务暂时不可用，请稍后再试'`，防止业务误抛 `500` 泄露细节。
  - 若非 `HttpException` 且识别为上传超限（如 Multer `LIMIT_FILE_SIZE` 错误）：返回 `413`、`PAYLOAD_TOO_LARGE`、`'上传文件超过大小限制'`。
  - 其余未知异常统一返回 `500`、`INTERNAL_ERROR`、`'服务暂时不可用，请稍后再试'`。
- 若响应已发送（`response.headersSent`），仅记录日志不再尝试重复写响应头。

### 4. 架构与目录边界

新建 `apps/api/src/common/` 存放跨模块基础 HTTP 构件（`request-id.middleware.ts`、`all-exceptions.filter.ts`）。该目录不属于 `auth`/`categories`/`foods`/`orders` 业务域，仅依赖 `@nestjs/common`、`node:crypto`、`@scanorder/contracts` 与 `../telemetry/logger.js`，不形成依赖循环，满足 `check:architecture` 与 `policy.mjs` 的单文件 300 行预算。

### 5. 前端适配（`apps/web/src/api.ts`）

- 新增 `export class ApiError extends Error`，挂载 `readonly statusCode: number`、`readonly code?: ApiErrorCode`、`readonly details?: string[]`、`readonly requestId?: string`。
- 当 `!response.ok` 时，按统一错误结构解析：
  - 若存在非空 `details` 字符串数组，`Error.message` 使用 `details.join('；')`（维持现有表单/多错提示体验）；
  - 否则使用字符串 `message`，兜底 `'请求失败，请稍后重试'`。
- 现有调用点捕获 `error instanceof Error` 的逻辑全部保持兼容；未来多端或新页面可直接判断 `error instanceof ApiError && error.code === ...`。

### 6. 验证策略

- **单元测试**：在 `apps/api/test/unit.test.ts` 直接测试 `requestIdMiddleware` 与 `AllExceptionsFilter` 的全部分支（合法/非法 `x-request-id`、单/多条校验错、`401/403/404/409/413/429`、未知 `500` 脱敏、日志含 `requestId` 且不含密码/备注）。
- **真实数据库集成测试**：在 `apps/api/test/integration.test.ts` 对真实 HTTP 链路校验错误响应体结构、`code`、`x-request-id` 与 `requestId` 一致性，以及明细触发器异常时 `500` 响应不泄露触发器文本或堆栈。
- **前端测试**：在 `apps/web/src/test/` 新增 `ApiError` 解析单测，覆盖统一结构（含 `details` / `code` / `requestId`）与异常/非 JSON 兜底。
- **工程门禁**：运行 `node scripts/harness/verify.mjs windows-ci` 与 `pnpm test:integration`（并按 `docs/manifest.json` 逐篇核实及 `docs:ack` 受影响文档）。

## Risks / Trade-offs

- **[Risk] 对外错误体格式变化属于破坏性变更** → 仓库当前处于早期且前后端同仓联调，随本变更同步更新 `apps/web/src/api.ts`；在 `proposal.md` 中显式标记 `**BREAKING**`。
- **[Risk] Express 层 `body-parser` / JSON 解析错误或 `harnessHttp` 之前抛错** → `requestIdMiddleware` 挂载在最外层并保持零抛错；JSON 语法错由 NestJS / Express 错误链进入时若未进入 `ExceptionFilter`，可在集成测试中确认或按需验证；当前主路径覆盖全部路由、守卫、拦截器、管道与控制器异常。
- **[Risk] Multer `FileInterceptor` 在抛超限异常时可能已被 NestJS 转为 `PayloadTooLargeException`** → 过滤器同时兼容 `HttpException(413)` 与原始 `LIMIT_FILE_SIZE` 错误特征，确保返回一致的 `413` 与 `PAYLOAD_TOO_LARGE`。
- **[Risk] `500` 日志泄露敏感信息** → 日志只输出 `safeMessage(exception)`、`requestId`、`method`、`route` 与 `statusCode`，严禁记录请求正文、查询字符串、Cookie 或订单备注。
- **[Risk] `APP_FILTER` 影响 `apps/api/src/app.module.ts` 与 `docs/manifest.json` 来源指纹** → 实施时对照 `docs/manifest.json` 核实受影响文档并逐篇执行 `pnpm docs:ack`（禁用 `--all`）。
