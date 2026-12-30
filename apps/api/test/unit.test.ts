import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { Repository } from 'typeorm';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  PayloadTooLargeException,
  UnauthorizedException,
  type ArgumentsHost,
} from '@nestjs/common';
import type { ApiErrorResponse } from '@scanorder/contracts';
import type { Response } from 'express';
import { AllExceptionsFilter } from '../src/common/all-exceptions.filter.js';
import {
  REQUEST_ID_PATTERN,
  requestIdMiddleware,
  type RequestWithId,
} from '../src/common/request-id.middleware.js';
import { workspaceRoot } from '../src/config/index.js';
import { CategoryEntity } from '../src/categories/entities/category.entity.js';
import { CategoriesService } from '../src/categories/index.js';
import { CreateFoodDto } from '../src/foods/dto/create-food.dto.js';
import { FoodEntity } from '../src/foods/entities/food.entity.js';
import { FoodsService } from '../src/foods/foods.service.js';
import { parseExport, prepareFoods } from '../src/import/foods-importer.js';
import { CreateOrderDto } from '../src/orders/dto/create-order.dto.js';
import { isPasswordHash, verifyPassword } from '../src/auth/password.js';
import { ImageStorageService } from '../src/storage/image-storage.service.js';
import { createImageFilename, inspectImage } from '../src/storage/image.js';

async function temporary() {
  const base = resolve(workspaceRoot, '.local');
  await mkdir(base, { recursive: true });
  return mkdtemp(resolve(base, 'unit-'));
}

test('multipart 的 false 保持为 false，非法布尔值和价格被拒绝', () => {
  const input = {
    category: '纸巾',
    name: '纸巾',
    description: '一包',
    priceCents: '100',
    recommended: 'false',
  };
  const dto = plainToInstance(CreateFoodDto, input);
  assert.equal(dto.recommended, false);
  assert.equal(dto.priceCents, 100);
  assert.equal(validateSync(dto).length, 0);
  assert.ok(validateSync(plainToInstance(CreateFoodDto, { ...input, recommended: 'yes' })).length);
  assert.ok(validateSync(plainToInstance(CreateFoodDto, { ...input, priceCents: '-1' })).length);
});

test('空订单、负数量和非整数用餐人数均不通过校验', () => {
  const valid = {
    tableNumber: '3111',
    guestCount: 2,
    comment: '',
    items: [{ foodId: 'a151b3fc-9597-4cc6-ad25-9ba712978c78', quantity: 1 }],
  };
  assert.equal(validateSync(plainToInstance(CreateOrderDto, valid)).length, 0);
  for (const invalid of [
    { ...valid, items: [] },
    { ...valid, guestCount: 1.5 },
    { ...valid, items: [{ ...valid.items[0], quantity: -1 }] },
  ]) {
    assert.ok(validateSync(plainToInstance(CreateOrderDto, invalid)).length);
  }
});

test('识别真实图片，拒绝伪装为图片的文本', async () => {
  const image = await readFile(resolve(workspaceRoot, 'examples/images/纸巾.png'));
  assert.equal(await inspectImage(image), 'jpg');
  await assert.rejects(inspectImage(Buffer.from('伪图片')), /真实/);
});

test('兼容 JSON 数组、JSON Lines 与 UTF-8 BOM', () => {
  assert.equal(parseExport('\uFEFF[{"name":"纸巾"}]').length, 1);
  assert.equal(parseExport('{"name":"纸巾"}\n{"name":"花甲"}\n').length, 2);
  assert.throws(() => parseExport(''), /为空/);
  assert.throws(() => parseExport('{bad}'), /第1行/);
});

test('菜品预检支持中文图片和 Extended JSON 编号，并汇总缺图错误', async () => {
  const result = await prepareFoods(
    resolve(workspaceRoot, 'examples/foods.json'),
    resolve(workspaceRoot, 'examples/images'),
  );
  assert.equal(result.length, 3);
  assert.equal(result[1]?.priceCents, 2800);
  const directory = await temporary();
  try {
    const file = resolve(directory, 'foods.json');
    await writeFile(
      file,
      JSON.stringify([
        {
          _id: { $oid: '64a000000000000000000001' },
          category: '纸巾',
          name: '纸巾',
          price: 1,
          description: '一包',
          image: '/images/不存在.png',
          recommended: false,
        },
        {
          _id: { $oid: '64a000000000000000000001' },
          category: '纸巾',
          name: '纸巾',
          price: 1,
          description: '一包',
          image: '/images/纸巾.png',
          recommended: false,
        },
      ]),
    );
    await assert.rejects(
      prepareFoods(file, resolve(workspaceRoot, 'examples/images')),
      /第1条：[\s\S]*第2条：[\s\S]*重复/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('图片写入后数据库保存失败，会清理本次上传文件', async () => {
  const directory = await temporary();
  try {
    const repository = {
      create: (input: unknown) => input,
      save: () => {
        throw new Error('模拟数据库故障');
      },
    } as unknown as Repository<FoodEntity>;
    const categoryRepository = {
      existsBy: async () => true,
    } as unknown as Repository<CategoryEntity>;
    const service = new FoodsService(
      repository,
      new CategoriesService(categoryRepository),
      new ImageStorageService(directory),
    );
    const image = await readFile(resolve(workspaceRoot, 'examples/images/纸巾.png'));
    await assert.rejects(
      service.create(
        {
          categoryId: 'a151b3fc-9597-4cc6-ad25-9ba712978c78',
          name: '纸巾',
          description: '一包',
          priceCents: 100,
          recommended: false,
        },
        image,
      ),
      /数据库故障/,
    );
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('商家密码哈希只接受 scrypt 格式并正确校验口令', () => {
  const hash =
    'scrypt$74c7eb69e108ad818bd53b5685608161$9311a396f129c49770063757023ea2cf9cf7a6c864656866e5589068531dbc9364c4fe4413e31ba1af4ed36ced6325ed5e050472b943fbe9142419b33e1730cb';
  assert.equal(isPasswordHash(hash), true);
  assert.equal(verifyPassword('scanorder-admin', hash), true);
  assert.equal(verifyPassword('错误口令', hash), false);
  assert.equal(isPasswordHash('plain-text'), false);
});

test('导入图片按内容复用，并拒绝同名不同内容', async () => {
  const directory = await temporary();
  try {
    const storage = new ImageStorageService(directory);
    const image = await readFile(resolve(workspaceRoot, 'examples/images/纸巾.png'));
    const other = await readFile(resolve(workspaceRoot, 'examples/images/花甲.png'));
    const extension = await inspectImage(image);
    const filename = createImageFilename(image, extension);

    assert.equal((await storage.saveImported(image, filename)).created, true);
    assert.equal((await storage.saveImported(image, filename)).created, false);

    await storage.remove(filename);
    await writeFile(resolve(directory, filename), other);
    await assert.rejects(storage.saveImported(image, filename), /目标图片内容不一致/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function createMockHttp(input: {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  requestId?: string;
}) {
  const responseHeaders = new Map<string, string>();
  let statusCode = 200;
  let jsonBody: unknown;
  const request = {
    method: input.method ?? 'POST',
    path: input.path ?? '/api/orders',
    headers: input.headers ?? {},
    requestId: input.requestId,
  } as RequestWithId;
  const response = {
    headersSent: false,
    setHeader(name: string, value: string) {
      responseHeaders.set(name.toLowerCase(), value);
      return this;
    },
    getHeader(name: string) {
      return responseHeaders.get(name.toLowerCase());
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: unknown) {
      jsonBody = body;
      (response as { headersSent: boolean }).headersSent = true;
      return this;
    },
  } as unknown as Response;
  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
  return {
    request,
    response,
    host,
    getStatus: () => statusCode,
    getHeader: (name: string) => responseHeaders.get(name.toLowerCase()),
    getBody: () => jsonBody as ApiErrorResponse,
  };
}

test('requestIdMiddleware 透传合法标识并重置缺失或非法标识', () => {
  const valid = createMockHttp({ headers: { 'x-request-id': 'client-req_01' } });
  let nextCalls = 0;
  requestIdMiddleware(valid.request, valid.response, () => {
    nextCalls += 1;
  });
  assert.equal(nextCalls, 1);
  assert.equal(valid.request.requestId, 'client-req_01');
  assert.equal(valid.getHeader('x-request-id'), 'client-req_01');

  for (const headers of [{} as Record<string, string>, { 'x-request-id': 'bad id!' }]) {
    const ctx = createMockHttp({ headers });
    requestIdMiddleware(ctx.request, ctx.response, () => {});
    assert.ok(ctx.request.requestId);
    assert.match(ctx.request.requestId, REQUEST_ID_PATTERN);
    assert.equal(ctx.getHeader('x-request-id'), ctx.request.requestId);
  }
});

test('AllExceptionsFilter 统一映射参数校验与各类 HTTP 状态码', () => {
  const filter = new AllExceptionsFilter();

  const single = createMockHttp({ requestId: 'req-single' });
  filter.catch(new BadRequestException(['数量至少为1']), single.host);
  assert.equal(single.getStatus(), 400);
  assert.equal(single.getBody().code, 'VALIDATION_ERROR');
  assert.equal(single.getBody().message, '数量至少为1');
  assert.deepEqual(single.getBody().details, ['数量至少为1']);
  assert.equal(single.getBody().requestId, 'req-single');

  const multi = createMockHttp({ requestId: 'req-multi' });
  filter.catch(new BadRequestException(['数量至少为1', '桌号不能为空']), multi.host);
  assert.equal(multi.getStatus(), 400);
  assert.equal(multi.getBody().code, 'VALIDATION_ERROR');
  assert.equal(multi.getBody().message, '请求参数校验失败');
  assert.deepEqual(multi.getBody().details, ['数量至少为1', '桌号不能为空']);

  const uuidErr = createMockHttp({ requestId: 'req-uuid' });
  filter.catch(new BadRequestException('Validation failed (uuid v4 is expected)'), uuidErr.host);
  assert.equal(uuidErr.getStatus(), 400);
  assert.equal(uuidErr.getBody().code, 'VALIDATION_ERROR');
  assert.equal('details' in uuidErr.getBody(), false);

  const cases: Array<[Error | object, number, ApiErrorResponse['code']]> = [
    [new UnauthorizedException('请先登录'), 401, 'UNAUTHORIZED'],
    [new ForbiddenException('无权限'), 403, 'FORBIDDEN'],
    [new NotFoundException('订单不存在'), 404, 'NOT_FOUND'],
    [new ConflictException('状态冲突'), 409, 'CONFLICT'],
    [new PayloadTooLargeException('文件过大'), 413, 'PAYLOAD_TOO_LARGE'],
    [new HttpException('操作过于频繁', HttpStatus.TOO_MANY_REQUESTS), 429, 'TOO_MANY_REQUESTS'],
    [{ name: 'MulterError', code: 'LIMIT_FILE_SIZE' }, 413, 'PAYLOAD_TOO_LARGE'],
  ];
  for (const [error, expectedStatus, expectedCode] of cases) {
    const ctx = createMockHttp({ requestId: `req-${expectedStatus}` });
    filter.catch(error, ctx.host);
    assert.equal(ctx.getStatus(), expectedStatus);
    assert.equal(ctx.getHeader('x-request-id'), `req-${expectedStatus}`);
    assert.equal(ctx.getBody().statusCode, expectedStatus);
    assert.equal(ctx.getBody().code, expectedCode);
    assert.equal('details' in ctx.getBody(), false);
    assert.equal(Number.isNaN(Date.parse(ctx.getBody().timestamp)), false);
  }
});

test('AllExceptionsFilter 对未知异常脱敏响应并在日志中关联 requestId', () => {
  const filter = new AllExceptionsFilter();
  const ctx = createMockHttp({ requestId: 'req-secret-500', method: 'POST', path: '/api/orders' });
  const written: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    written.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }) as typeof process.stdout.write;
  try {
    filter.catch(
      new Error('连接失败 postgresql://admin:supersecret@db:5432/scanorder 备注=秘密辣度'),
      ctx.host,
    );
  } finally {
    process.stdout.write = originalWrite;
  }

  assert.equal(ctx.getStatus(), 500);
  const body = ctx.getBody();
  assert.equal(body.code, 'INTERNAL_ERROR');
  assert.equal(body.message, '服务暂时不可用，请稍后再试');
  assert.equal(body.requestId, 'req-secret-500');
  assert.equal(JSON.stringify(body).includes('supersecret'), false);
  assert.equal(JSON.stringify(body).includes('stack'), false);

  assert.equal(written.length, 1);
  const log = JSON.parse(written[0]!) as Record<string, unknown>;
  assert.equal(log.requestId, 'req-secret-500');
  assert.equal(log.statusCode, 500);
  assert.equal(log.code, 'INTERNAL_ERROR');
  assert.equal(String(log.message).includes('supersecret'), false);
  assert.equal(String(log.message).includes('[已脱敏]'), true);
});
