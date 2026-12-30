# Tasks

## 1. 共享错误契约

- [x] 1.1 在 `packages/contracts/src/index.ts` 定义并导出 `ApiErrorCode` 联合类型与 `ApiErrorResponse` 接口（含 `statusCode`、`code`、`message`、`details?`、`requestId`、`timestamp`），验证 `pnpm --filter @scanorder/contracts build` 与 `pnpm --filter @scanorder/contracts typecheck` 通过。

## 2. 全环境请求标识中间件

- [x] 2.1 新增 `apps/api/src/common/request-id.middleware.ts`，校验并透传合法 `x-request-id`（`/^[a-z0-9_-]{1,64}$/i`）或生成 `randomUUID()`，同时写入请求扩展字段与响应头 `x-request-id`；在 `apps/api/src/app.ts` 无条件挂载于 `harnessHttp` 之前，并调整 `apps/api/src/telemetry/http.ts` 复用已挂载的 `requestId`，验证 `pnpm --filter @scanorder/api typecheck` 通过。
- [x] 2.2 在 `apps/api/test/unit.test.ts` 补充 `requestIdMiddleware` 单元测试（覆盖合法入参透传、缺失与非法格式重置生成、响应头回写），验证 `pnpm --filter @scanorder/api test` 通过。

## 3. 全局异常过滤器

- [x] 3.1 新增 `apps/api/src/common/all-exceptions.filter.ts`（使用 `@Catch()`、`JsonLogger('异常')` 与 `safeMessage()`，禁止直接调用 `console`），按 `design.md` 实现 `HttpException`（含 `ValidationPipe` 多条/单条错误、`ParseUUIDPipe`、`401/403/404/409/413/429`）、Multer `LIMIT_FILE_SIZE` 与未知 `500` 脱敏映射；在 `apps/api/src/app.module.ts` 通过 `APP_FILTER` 注册，验证 `pnpm --filter @scanorder/api typecheck` 通过。
- [x] 3.2 在 `apps/api/test/unit.test.ts` 补充 `AllExceptionsFilter` 单元测试（覆盖单/多条参数校验、`401/403/404/409/413/429`、`LIMIT_FILE_SIZE`、未知 `500` 脱敏及日志包含 `requestId` 且不含凭据/备注），验证 `pnpm --filter @scanorder/api test` 通过。

## 4. 前端错误解析适配

- [x] 4.1 更新 `apps/web/src/api.ts`，新增继承 `Error` 的 `ApiError` 类（携带 `statusCode`、`code`、`details`、`requestId`），解析 `ApiErrorResponse` 并在存在非空 `details` 时以 `details.join('；')` 作为展示消息以兼容现有页面，验证 `pnpm --filter @scanorder/web typecheck` 通过。
- [x] 4.2 在 `apps/web/src/test/` 新增 `ApiError` 解析单元测试（覆盖统一结构解析、`details` 拼接、非 JSON 响应兜底及既有组件测试兼容性），验证 `pnpm --filter @scanorder/web test` 通过。

## 5. 端到端集成验收与文档同步

- [x] 5.1 在 `apps/api/test/integration.test.ts` 补充真实 HTTP 错误契约验收（覆盖多条校验 `400`、非法 UUID `400`、未匹配路径 `404`、鉴权 `401`、状态冲突 `409`、限流 `429`、上传超限 `413`、数据库触发器 `500` 脱敏，以及普通运行模式下合法/非法 `x-request-id` 与响应体 `requestId` 一致性），验证 `pnpm test:integration` 通过。
- [x] 5.2 按实际受影响范围更新相关工程文档（如 `docs/SECURITY.md` 或 `docs/RELIABILITY.md` 中的错误契约与请求标识说明），对照 `docs/manifest.json` 逐篇核实并执行 `pnpm docs:ack`（禁用 `--all`），验证 `node scripts/harness/verify.mjs windows-ci` 全部通过（退出码 `0`）。

## Workflow follow-up

- 实施完成并通过本地验证后，按项目工作流同步 `api-error-contract` 正式规范并归档 `unify-api-error-contract` 变更。
