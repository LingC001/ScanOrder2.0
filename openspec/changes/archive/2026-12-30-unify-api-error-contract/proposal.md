# Proposal

## Why

当前 `apps/api` 依赖 NestJS 内置默认 `BaseExceptionFilter`，在面向未来多端（小程序、App、独立后台）与多系统演进时存在三处契约短板：参数校验失败的 `message` 返回 `string[]` 而业务异常返回 `string`，字段形态不统一；缺少稳定的英文大写错误码 `code`，调用方无法脱离易变的中文文案做分支处理或国际化；普通运行模式下缺少全环境 `x-request-id` 请求标识，错误响应体也未携带 `requestId` 和时间戳，用户报障难以与服务端日志关联。本项目目前处于早期阶段，现在固化统一的错误响应契约成本最低，且可避免后续多端接入后出现破坏性变更。

## What Changes

- **BREAKING**（仅针对 `/api/*` 错误响应体结构）：所有 `/api/*` 失败响应统一返回固定 JSON 结构 `{ statusCode, code, message, details?, requestId, timestamp }`，`message` 固定为单个字符串，多条参数校验错误统一放入可选数组 `details`；正常 `2xx` 成功响应结构保持不变，现有真实 HTTP 状态码语义（`400`、`401`、`403`、`404`、`409`、`413`、`429`、`500`）保持不变。
- 新增稳定错误码集合（`VALIDATION_ERROR`、`BAD_REQUEST`、`UNAUTHORIZED`、`FORBIDDEN`、`NOT_FOUND`、`CONFLICT`、`PAYLOAD_TOO_LARGE`、`TOO_MANY_REQUESTS`、`INTERNAL_ERROR`），通过共享契约包 `@scanorder/contracts` 统一导出类型定义。
- 强化未知异常处理与隐私边界：`500` 未预期异常对外仅返回通用脱敏提示与 `INTERNAL_ERROR`，禁止泄露底层数据库报错、内部路径或堆栈；异常详情经统一日志与脱敏机制记录，并排除数据库凭据、授权头、请求正文与订单备注。
- 新增全环境请求标识透传：无论是否启用 Harness 观测模式，所有 HTTP 响应均返回 `x-request-id`（合法客户端入参透传，非法格式重置生成），错误响应体中的 `requestId` 与响应头 `x-request-id` 及服务端错误日志保持一致。
- 前端 `apps/web` 解析并保留结构化错误字段（`statusCode`、`code`、`details`、`requestId`），同时保持既有页面错误文案展示与测试兼容。

> 注：`docs/product/` 当前仅含首次点餐流程原稿，本变更属于通用接口契约治理，无对应业务原稿。

## Capabilities

### New Capabilities

- `api-error-contract`: 统一 `/api/*` 错误响应结构、真实 HTTP 状态语义、稳定错误码、未知异常脱敏及全环境 `x-request-id` 请求标识关联行为。

### Modified Capabilities

无。现有 `ordering`、`merchant-admin`、`account-sessions`、`agent-observability` 等规范均未修改业务规则或成功响应行为；错误响应体与请求追踪头的全环境契约由新能力 `api-error-contract` 统一承接。

## Impact

- 共享包：`packages/contracts` 新增错误码与统一错误响应类型导出。
- 后端：`apps/api` 新增全环境请求标识中间件与全局异常过滤器，调整应用入口与 Harness HTTP 中间件以复用同一 `requestId`。
- 前端：`apps/web` 请求封装升级为解析统一错误响应并保留结构化字段。
- 测试与文档：补充单元、集成与前端错误解析测试；实施时按影响范围核对并更新相关工程文档及知识清单。
- 数据库与部署：不改动数据库表结构、迁移脚本或 `2xx` 业务响应契约。
