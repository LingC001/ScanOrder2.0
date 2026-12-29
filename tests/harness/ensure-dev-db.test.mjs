import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureDevDatabase,
  parseDatabaseUrlFromEnvText,
  resolveDatabaseTarget,
} from '../../scripts/ensure-dev-db.mjs';

async function withTempDir(run) {
  const dir = mkdtempSync(join(tmpdir(), 'scanorder-dev-db-'));
  try {
    return await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('parseDatabaseUrlFromEnvText 解析常规、引号、export 与注释行', () => {
  assert.equal(
    parseDatabaseUrlFromEnvText('DATABASE_URL=postgresql://u:p@127.0.0.1:5433/scanorder'),
    'postgresql://u:p@127.0.0.1:5433/scanorder',
  );
  assert.equal(
    parseDatabaseUrlFromEnvText('DATABASE_URL="postgresql://u:p@127.0.0.1:5433/scanorder"'),
    'postgresql://u:p@127.0.0.1:5433/scanorder',
  );
  assert.equal(
    parseDatabaseUrlFromEnvText("export DATABASE_URL='postgres://u:p@localhost:5432/db'"),
    'postgres://u:p@localhost:5432/db',
  );
  assert.equal(
    parseDatabaseUrlFromEnvText(
      [
        '# DATABASE_URL=postgresql://ignored/db',
        'PORT=3000',
        'DATABASE_URL=postgresql://u:p@127.0.0.1:5433/scanorder # 行尾注释',
      ].join('\n'),
    ),
    'postgresql://u:p@127.0.0.1:5433/scanorder',
  );
  assert.equal(parseDatabaseUrlFromEnvText('PORT=3000\n# only comment'), undefined);
});

test('resolveDatabaseTarget 环境变量优先于 .env，默认端口为 5432，非法值抛错', async () => {
  await withTempDir((dir) => {
    const envPath = join(dir, '.env');
    writeFileSync(envPath, 'DATABASE_URL=postgresql://u:p@127.0.0.1:5433/scanorder\n');

    assert.deepEqual(resolveDatabaseTarget({ env: {}, envPath }), {
      host: '127.0.0.1',
      port: 5433,
      raw: 'postgresql://u:p@127.0.0.1:5433/scanorder',
    });

    assert.deepEqual(
      resolveDatabaseTarget({
        env: { DATABASE_URL: 'postgres://u:p@db.internal/app' },
        envPath,
      }),
      {
        host: 'db.internal',
        port: 5432,
        raw: 'postgres://u:p@db.internal/app',
      },
    );

    assert.throws(
      () => resolveDatabaseTarget({ env: {}, envPath: join(dir, 'missing.env') }),
      /DATABASE_URL/,
    );
    assert.throws(
      () => resolveDatabaseTarget({ env: { DATABASE_URL: 'mysql://127.0.0.1:3306/db' }, envPath }),
      /DATABASE_URL/,
    );
  });
});

test('ensureDevDatabase 在端口已连通时直接返回且不调用 Docker', async () => {
  await withTempDir(async (dir) => {
    const envPath = join(dir, '.env');
    const composePath = join(dir, 'compose.yaml');
    writeFileSync(envPath, 'DATABASE_URL=postgresql://u:p@127.0.0.1:5433/scanorder\n');
    writeFileSync(composePath, 'services: {}\n');
    let dockerCalls = 0;
    const logs = [];
    const errors = [];

    const ok = await ensureDevDatabase({
      env: {},
      envPath,
      composePath,
      probe: async () => true,
      runDockerCompose: () => {
        dockerCalls += 1;
        return true;
      },
      log: (msg) => logs.push(msg),
      errorLog: (msg) => errors.push(msg),
    });

    assert.equal(ok, true);
    assert.equal(dockerCalls, 0);
    assert.equal(errors.length, 0);
    assert.match(logs[0], /数据库已就绪：127\.0\.0\.1:5433/);
  });
});

test('ensureDevDatabase 在 5433 未启动且存在 compose.yaml 时自动拉起并复检', async () => {
  await withTempDir(async (dir) => {
    const envPath = join(dir, '.env');
    const composePath = join(dir, 'compose.yaml');
    writeFileSync(envPath, 'DATABASE_URL=postgresql://u:p@127.0.0.1:5433/scanorder\n');
    writeFileSync(composePath, 'services: {}\n');
    let probeCount = 0;
    let dockerCalls = 0;
    const logs = [];

    const ok = await ensureDevDatabase({
      env: {},
      envPath,
      composePath,
      probe: async () => {
        probeCount += 1;
        return probeCount >= 2;
      },
      runDockerCompose: () => {
        dockerCalls += 1;
        return true;
      },
      log: (msg) => logs.push(msg),
      errorLog: () => assert.fail('不应输出错误'),
    });

    assert.equal(ok, true);
    assert.equal(dockerCalls, 1);
    assert.equal(probeCount, 2);
    assert.match(logs.join('\n'), /Docker 数据库已启动：127\.0\.0\.1:5433/);
  });
});

test('ensureDevDatabase 在 Docker 启动失败时输出中文提示并返回 false', async () => {
  await withTempDir(async (dir) => {
    const envPath = join(dir, '.env');
    const composePath = join(dir, 'compose.yaml');
    writeFileSync(envPath, 'DATABASE_URL=postgresql://u:p@127.0.0.1:5433/scanorder\n');
    writeFileSync(composePath, 'services: {}\n');
    const errors = [];

    const ok = await ensureDevDatabase({
      env: {},
      envPath,
      composePath,
      probe: async () => false,
      runDockerCompose: () => false,
      log: () => {},
      errorLog: (msg) => errors.push(msg),
    });

    assert.equal(ok, false);
    assert.match(errors.join('\n'), /Docker Desktop/);
    assert.match(errors.join('\n'), /pnpm db:up/);
  });
});

test('ensureDevDatabase 在 5432 未启动时不调用 Docker 并提示 pnpm db:local', async () => {
  await withTempDir(async (dir) => {
    const envPath = join(dir, '.env');
    const composePath = join(dir, 'compose.yaml');
    writeFileSync(envPath, 'DATABASE_URL=postgresql://u:p@127.0.0.1:5432/scanorder\n');
    writeFileSync(composePath, 'services: {}\n');
    let dockerCalls = 0;
    const errors = [];

    const ok = await ensureDevDatabase({
      env: {},
      envPath,
      composePath,
      probe: async () => false,
      runDockerCompose: () => {
        dockerCalls += 1;
        return true;
      },
      log: () => {},
      errorLog: (msg) => errors.push(msg),
    });

    assert.equal(ok, false);
    assert.equal(dockerCalls, 0);
    assert.match(errors.join('\n'), /pnpm db:local/);
  });
});

test('ensureDevDatabase 在其他主机未启动时不调用 Docker 并输出通用提示', async () => {
  await withTempDir(async (dir) => {
    const envPath = join(dir, '.env');
    const composePath = join(dir, 'compose.yaml');
    writeFileSync(envPath, 'DATABASE_URL=postgresql://u:p@db.example.com:5433/scanorder\n');
    writeFileSync(composePath, 'services: {}\n');
    let dockerCalls = 0;
    const errors = [];

    const ok = await ensureDevDatabase({
      env: {},
      envPath,
      composePath,
      probe: async () => false,
      runDockerCompose: () => {
        dockerCalls += 1;
        return true;
      },
      log: () => {},
      errorLog: (msg) => errors.push(msg),
    });

    assert.equal(ok, false);
    assert.equal(dockerCalls, 0);
    assert.match(errors.join('\n'), /db\.example\.com:5433/);
    assert.match(errors.join('\n'), /DATABASE_URL/);
  });
});
