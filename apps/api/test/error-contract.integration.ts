import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AdminCategory, ApiErrorCode, ApiErrorResponse } from '@scanorder/contracts';
import { REQUEST_ID_PATTERN } from '../src/common/request-id.middleware.js';
import { MAX_IMAGE_SIZE } from '../src/storage/image.js';
import {
  adminForm as sendAdminForm,
  jsonRequest as sendJsonRequest,
  request as sendRequest,
} from './integration-helpers.js';

export async function assertErrorContract(
  response: Response,
  expectedStatus: number,
  expectedCode: ApiErrorCode,
): Promise<ApiErrorResponse> {
  assert.equal(response.status, expectedStatus);
  const headerRequestId = response.headers.get('x-request-id');
  assert.ok(headerRequestId);
  assert.match(headerRequestId, REQUEST_ID_PATTERN);
  const body = (await response.json()) as ApiErrorResponse;
  assert.equal(body.statusCode, expectedStatus);
  assert.equal(body.code, expectedCode);
  assert.equal(typeof body.message, 'string');
  assert.ok(body.message.length > 0);
  assert.equal(body.requestId, headerRequestId);
  assert.equal(Number.isNaN(Date.parse(body.timestamp)), false);
  return body;
}

export function registerErrorContractTests(context: {
  getBase: () => string;
  getCustomerCookie: () => string;
  getAdminCookie: () => string;
}): void {
  test('统一错误响应结构覆盖 400/401/404/409/413 与全环境 x-request-id 关联', async () => {
    const base = context.getBase();
    const customerCookie = context.getCustomerCookie();
    const adminCookie = context.getAdminCookie();

    // 401 未登录
    const unauth = await fetch(`${base}/api/foods`);
    const unauthBody = await assertErrorContract(unauth, 401, 'UNAUTHORIZED');
    assert.equal('details' in unauthBody, false);

    // 404 未匹配路由
    const notFound = await fetch(`${base}/api/non-existent-route`);
    const notFoundBody = await assertErrorContract(notFound, 404, 'NOT_FOUND');
    assert.equal('details' in notFoundBody, false);

    // 400 多条参数校验失败 + 合法 x-request-id 透传
    const multiInvalid = await sendRequest(base, '/orders', customerCookie, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-request-id': 'client-req_01',
      },
      body: JSON.stringify({
        tableNumber: '',
        guestCount: 9,
        comment: '',
        items: [],
      }),
    });
    const multiBody = await assertErrorContract(multiInvalid, 400, 'VALIDATION_ERROR');
    assert.equal(multiBody.requestId, 'client-req_01');
    assert.equal(multiBody.message, '请求参数校验失败');
    assert.ok(Array.isArray(multiBody.details) && multiBody.details.length >= 2);

    // 400 非法 UUID + 非法 x-request-id 重置
    const badUuid = await sendRequest(base, '/admin/orders/not-a-uuid', adminCookie, {
      headers: { 'x-request-id': 'bad id!' },
    });
    const badUuidBody = await assertErrorContract(badUuid, 400, 'VALIDATION_ERROR');
    assert.notEqual(badUuidBody.requestId, 'bad id!');
    assert.equal('details' in badUuidBody, false);

    // 409 分类名称重复冲突（无 details）
    const categories = (await (
      await sendRequest(base, '/admin/categories', adminCookie)
    ).json()) as AdminCategory[];
    const conflict = await sendJsonRequest(base, '/admin/categories', adminCookie, 'POST', {
      name: categories[0]!.name,
    });
    const conflictBody = await assertErrorContract(conflict, 409, 'CONFLICT');
    assert.equal('details' in conflictBody, false);

    // 413 上传文件超限
    const oversized = Buffer.alloc(MAX_IMAGE_SIZE + 1, 0);
    const tooLarge = await sendAdminForm(
      base,
      adminCookie,
      '/admin/foods',
      'POST',
      {
        categoryId: categories[0]!.id,
        name: '超限图片',
        priceCents: '100',
        description: '测试',
        recommended: 'false',
      },
      oversized,
    );
    const tooLargeBody = await assertErrorContract(tooLarge, 413, 'PAYLOAD_TOO_LARGE');
    assert.equal('details' in tooLargeBody, false);
  });
}
