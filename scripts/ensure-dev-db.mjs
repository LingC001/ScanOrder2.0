import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultEnvPath = resolve(root, '.env');
const defaultComposePath = resolve(root, 'compose.yaml');
const invalidUrlMessage = '请在根目录 .env 中设置有效的 PostgreSQL DATABASE_URL';

export function parseDatabaseUrlFromEnvText(text) {
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const match = /^DATABASE_URL\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const value = match[1].trim();
    if (!value) return undefined;
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      return value.slice(1, -1).trim() || undefined;
    }
    const commentIndex = value.search(/\s#/);
    const stripped = (commentIndex >= 0 ? value.slice(0, commentIndex) : value).trim();
    return stripped || undefined;
  }
  return undefined;
}

export function resolveDatabaseTarget({ env = process.env, envPath = defaultEnvPath } = {}) {
  const fromEnv = env.DATABASE_URL?.trim();
  const raw =
    fromEnv ||
    (existsSync(envPath) ? parseDatabaseUrlFromEnvText(readFileSync(envPath, 'utf8')) : undefined);
  if (!raw || !/^postgres(?:ql)?:\/\//i.test(raw)) {
    throw new Error(invalidUrlMessage);
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(invalidUrlMessage);
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    throw new Error(invalidUrlMessage);
  }
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
  if (!host) {
    throw new Error(invalidUrlMessage);
  }
  const port = parsed.port ? Number(parsed.port) : 5432;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(invalidUrlMessage);
  }
  return { host, port, raw };
}

function probeAddress(host, port, timeoutMs) {
  return new Promise((accept) => {
    const socket = createConnection({ host, port });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      accept(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

export async function isPortReachable(host, port, timeoutMs = 1000) {
  if (host === 'localhost') {
    if (await probeAddress('127.0.0.1', port, timeoutMs)) return true;
    return probeAddress('::1', port, timeoutMs);
  }
  return probeAddress(host, port, timeoutMs);
}

function defaultRunDockerCompose() {
  const result = spawnSync('docker', ['compose', 'up', '-d', '--wait'], {
    cwd: root,
    stdio: 'inherit',
  });
  return result.status === 0 && !result.error;
}

export async function ensureDevDatabase({
  env = process.env,
  envPath = defaultEnvPath,
  composePath = defaultComposePath,
  probe = isPortReachable,
  runDockerCompose = defaultRunDockerCompose,
  log = console.log,
  errorLog = console.error,
} = {}) {
  const { host, port } = resolveDatabaseTarget({ env, envPath });
  if (await probe(host, port)) {
    log(`数据库已就绪：${host}:${port}`);
    return true;
  }

  const isLocalHost = host === '127.0.0.1' || host === 'localhost';
  if (isLocalHost && port === 5433 && existsSync(composePath)) {
    log(
      `检测到本地 Docker 数据库未启动（${host}:${port}），正在执行 docker compose up -d --wait...`,
    );
    const started = await runDockerCompose();
    if (!started) {
      errorLog(
        '自动启动 Docker 数据库失败。请确认 Docker Desktop 已启动，或手动运行 pnpm db:up；若不使用 Docker，可将 .env 中 DATABASE_URL 端口改为 5432 并先运行 pnpm db:local。',
      );
      return false;
    }
    if (!(await probe(host, port))) {
      errorLog(
        `Docker Compose 已执行完成，但仍无法连接到 ${host}:${port}。请检查容器日志或手动运行 pnpm db:up。`,
      );
      return false;
    }
    log(`Docker 数据库已启动：${host}:${port}`);
    return true;
  }

  if (isLocalHost && port === 5432) {
    errorLog(
      `无法连接到本地 PostgreSQL（${host}:${port}）。请另开终端先运行 pnpm db:local，或将 .env 中 DATABASE_URL 端口改为 5433 以通过 pnpm dev 自动启动 Docker 数据库。`,
    );
    return false;
  }

  errorLog(
    `无法连接到数据库（${host}:${port}），请确认目标 PostgreSQL 服务已启动且 .env 的 DATABASE_URL 配置正确。`,
  );
  return false;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const ok = await ensureDevDatabase();
    if (!ok) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
