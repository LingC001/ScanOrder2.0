# api-error-contract 规范

## Purpose

统一所有 `/api/*` 失败响应的结构、真实 HTTP 状态语义与稳定错误码，确保未知异常对外脱敏并与服务端日志安全关联，同时为所有运行模式提供一致的 `x-request-id` 请求追踪标识，便于未来多端与多系统稳定对接和故障定位。

## ADDED Requirements

### Requirement: 统一错误响应结构与 HTTP 状态语义

所有 `/api/*` 失败响应 SHALL 保持真实 HTTP 状态码，并返回包含 `statusCode`、`code`、`message`、`requestId` 和 `timestamp` 的 JSON 响应体；其中 `message` 固定为单一字符串，多条字段级校验错误通过可选 `details` 字符串数组返回，无明细错误时省略 `details`。

#### Scenario: 多条参数校验失败

- **WHEN** 客户端向 `/api/orders` 提交同时违反多项校验规则的请求体
- **THEN** 响应 HTTP 状态码为 `400`，`code` 为 `VALIDATION_ERROR`，`message` 为单一汇总字符串，`details` 包含全部字段校验错误文案且至少含两项

#### Scenario: 单条业务状态冲突

- **WHEN** 商家尝试将已完成的订单再次变更为已取消
- **THEN** 响应 HTTP 状态码为 `409`，`code` 为 `CONFLICT`，`message` 为单一字符串，且响应体不包含空 `details` 数组

#### Scenario: 非法路径参数或未匹配路由

- **WHEN** 客户端请求非法 UUID 路径参数或不存在的 `/api/*` 路径
- **THEN** 非法参数返回 `400`，未匹配路由返回 `404`，且两者均符合统一错误响应结构

### Requirement: 稳定错误码与可演进契约

错误响应 SHALL 通过稳定的英文大写 `code` 字段标识错误类别，使调用方无需依赖易变的中文提示文案进行分支判断；当前集合覆盖 `VALIDATION_ERROR`、`BAD_REQUEST`、`UNAUTHORIZED`、`FORBIDDEN`、`NOT_FOUND`、`CONFLICT`、`PAYLOAD_TOO_LARGE`、`TOO_MANY_REQUESTS` 和 `INTERNAL_ERROR`。

#### Scenario: 鉴权失败与登录限流

- **WHEN** 客户端未登录访问受保护接口或连续错误登录达到阈值
- **THEN** 未登录返回 HTTP `401` 且 `code` 为 `UNAUTHORIZED`，限流返回 HTTP `429` 且 `code` 为 `TOO_MANY_REQUESTS`

#### Scenario: 上传文件超过大小上限

- **WHEN** 已登录商家上传超过允许大小限制的菜品图片
- **THEN** 响应 HTTP 状态码为 `413`，`code` 为 `PAYLOAD_TOO_LARGE`，且返回统一错误响应结构

### Requirement: 未知异常脱敏与隐私边界

遇到未预期的 `500` 服务端异常时，对外响应 SHALL 仅返回 `INTERNAL_ERROR` 与通用错误提示，MUST NOT 暴露底层数据库错误、内部路径或代码堆栈；服务端日志 SHALL 经脱敏记录异常摘要，并排除数据库凭据、授权头、请求正文与订单备注。

#### Scenario: 数据库写入触发未捕获异常

- **WHEN** 订单保存期间底层数据库触发未预期的写入异常
- **THEN** 响应 HTTP 状态码为 `500`，`code` 为 `INTERNAL_ERROR`，`message` 为通用提示且不包含触发器文本、SQL 或堆栈信息

### Requirement: 全环境请求标识关联

所有运行模式下的 HTTP 响应 SHALL 返回 `x-request-id` 响应头，合法客户端入参（1 至 64 位字母、数字、下划线或连字符）SHALL 被原样透传，非法格式 MUST 被忽略并重新生成；错误响应体中的 `requestId` SHALL 与响应头 `x-request-id` 及服务端对应错误日志中的请求标识一致。

#### Scenario: 普通运行模式下的错误响应关联

- **WHEN** 服务未启用 Harness 观测模式且客户端收到 `400` 或 `500` 错误响应
- **THEN** 响应头包含 `x-request-id`，响应体 `requestId` 与该响应头完全一致

#### Scenario: 客户端传入合法与非法请求标识

- **WHEN** 客户端分别携带合法 `x-request-id` 与包含空白或特殊字符的非法 `x-request-id` 发起请求
- **THEN** 合法值在响应头和错误响应体中原样保留，非法值被替换为服务端新生成的有效标识
