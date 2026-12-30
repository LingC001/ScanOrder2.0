import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../api';

describe('ApiError 错误解析', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('解析统一错误响应体并保留状态码、错误码与 requestId', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            statusCode: 409,
            code: 'CONFLICT',
            message: '订单当前状态不允许此操作',
            requestId: 'req-conflict-1',
            timestamp: '2026-12-30T00:00:00.000Z',
          }),
          {
            status: 409,
            headers: {
              'Content-Type': 'application/json',
              'x-request-id': 'req-conflict-1',
            },
          },
        ),
      ),
    );

    await expect(api.updateOrderStatus('order-1', { status: 'cancelled' })).rejects.toSatisfy(
      (error: unknown) => {
        expect(error).toBeInstanceOf(ApiError);
        const apiError = error as ApiError;
        expect(apiError.message).toBe('订单当前状态不允许此操作');
        expect(apiError.statusCode).toBe(409);
        expect(apiError.code).toBe('CONFLICT');
        expect(apiError.details).toBeUndefined();
        expect(apiError.requestId).toBe('req-conflict-1');
        return true;
      },
    );
  });

  it('存在多条 details 时拼接展示文案并保留原始数组', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            message: '请求参数校验失败',
            details: ['数量至少为1', '用餐人数最多为5人'],
            requestId: 'req-valid-2',
            timestamp: '2026-12-30T00:00:00.000Z',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(
      api.createOrder({ tableNumber: 'A1', guestCount: 9, comment: '', items: [] }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(ApiError);
      const apiError = error as ApiError;
      expect(apiError.message).toBe('数量至少为1；用餐人数最多为5人');
      expect(apiError.code).toBe('VALIDATION_ERROR');
      expect(apiError.details).toEqual(['数量至少为1', '用餐人数最多为5人']);
      expect(apiError.requestId).toBe('req-valid-2');
      return true;
    });
  });

  it('非 JSON 失败响应回退默认提示并从响应头提取 requestId', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('Bad Gateway', {
          status: 502,
          headers: { 'x-request-id': 'req-gateway-3' },
        }),
      ),
    );

    await expect(api.foods()).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(ApiError);
      const apiError = error as ApiError;
      expect(apiError.message).toBe('请求失败，请稍后重试');
      expect(apiError.statusCode).toBe(502);
      expect(apiError.code).toBeUndefined();
      expect(apiError.requestId).toBe('req-gateway-3');
      return true;
    });
  });

  it('网络中断抛出中文提示，AbortError 原样透传', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('network down')));
    await expect(api.foods()).rejects.toThrow('网络连接失败，请稍后重试');

    const abort = new DOMException('aborted', 'AbortError');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(abort));
    await expect(api.foods()).rejects.toBe(abort);
  });
});
