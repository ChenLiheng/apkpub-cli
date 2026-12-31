import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import { z } from 'zod';
import { getConfigRoot } from '../config/store.js';
import { ApkpubError, ErrorCode } from '../errors/ApkpubError.js';
import { logger } from '../utils/logger.js';

const entrySchema = z.object({
  name: z.string().min(1),
  status: z.enum(['success', 'failed', 'unknown', 'skipped']),
  skipReason: z.enum(['disabled', 'strict_preflight_blocked']).optional(),
  versionCode: z.number().optional(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  code: z.enum(ErrorCode).optional(),
  retryable: z.boolean().optional(),
  attempted: z.boolean().optional(),
});
const historySchema = z.object({
  publishId: z.uuid(),
  retryOf: z.uuid().optional(),
  appId: z.string().min(1),
  startedAt: z.iso.datetime(),
  durationMs: z.number().nonnegative(),
  completed: z.boolean(),
  results: z.array(entrySchema).min(1),
});
export type HistoryRecord = z.infer<typeof historySchema>;
export type HistoryEntry = z.infer<typeof entrySchema>;

function invalid(message: string): never {
  throw new ApkpubError({ code: ErrorCode.INVALID_ARGUMENT, message, retryable: false });
}

function directory(): string {
  return path.join(getConfigRoot(), 'history');
}

/** 仅保存允许的元数据，排除配置、地址、文件路径和自由文本 */
export async function saveHistory(record: HistoryRecord): Promise<void> {
  const data = historySchema.parse(record);
  const dir = directory();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    await rename(temp, path.join(dir, `${data.publishId}.json`));
  } catch (err) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function readRecord(id: string): Promise<HistoryRecord> {
  if (!z.uuid().safeParse(id).success) invalid('发布 ID 格式无效');
  try {
    const raw = await readFile(path.join(directory(), `${id}.json`), 'utf8');
    const data = historySchema.parse(JSON.parse(raw));
    if (data.publishId !== id) invalid('发布 ID 不匹配');
    return data;
  } catch {
    invalid(`发布记录不存在或已损坏：${id}`);
  }
}

export async function listHistory(options: { app?: string; id?: string; limit?: number } = {}): Promise<HistoryRecord[]> {
  const { app, id, limit = 20 } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid('历史条数必须是 1 至 100 的整数');
  if (id !== undefined) {
    const record = await readRecord(id);
    if (app !== undefined && record.appId !== app) invalid('发布记录与应用不匹配');
    return [record];
  }
  const names = await readdir(directory()).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  // 新任务使用按时间排序的 UUIDv7，旧 UUIDv4 记录仍按内容中的开始时间参与排序
  const ordered: string[] = [];
  const legacy: string[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (id[14] === '7') ordered.push(id);
    else legacy.push(id);
  }
  const records: HistoryRecord[] = [];
  const collect = async (ids: string[], max: number) => {
    let matched = 0;
    for (const key of ids) {
      try {
        const record = await readRecord(key);
        if (app !== undefined && record.appId !== app) continue;
        records.push(record);
        if (++matched >= max) break;
      } catch {
        logger.warn('history', '跳过损坏的发布记录');
      }
    }
  };
  await collect(ordered.sort().reverse(), limit);
  await collect(legacy, Infinity);
  return records.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit);
}

function retryPath(id: string, name: string): string {
  const key = createHash('sha256').update(JSON.stringify([id, name])).digest('hex');
  return path.join(directory(), 'retries', key);
}

/** 上传前按原任务和渠道原子占用，防止重复执行同一条失败记录 */
export async function claimRetry(id: string, name: string, publishId: string): Promise<() => Promise<void>> {
  const file = retryPath(id, name);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const handle = await open(file, 'wx', 0o600).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'EEXIST') invalid('该渠道已重试，请查询新任务');
    throw err;
  });
  try {
    await handle.writeFile(publishId);
    await handle.close();
  } catch (err) {
    await handle.close().catch(() => undefined);
    await rm(file, { force: true });
    throw err;
  }
  // 仅在仍持有发布锁且尚未进入上传时允许归还本次占用
  return async () => {
    if (await readFile(file, 'utf8') === publishId) await rm(file);
  };
}

/** 重试只能缩小到指定任务中明确失败的渠道 */
export async function retryTargets(app: string, id: string, names?: string[]): Promise<HistoryEntry[]> {
  const [record] = await listHistory({ app, id });
  if (!record.completed) invalid('任务未完成，请先核实各渠道状态');
  const failed: HistoryEntry[] = [];
  for (const entry of record.results) {
    if (entry.status !== 'failed' || entry.code === ErrorCode.PUBLISH_LOCKED) continue;
    // 重试尚未进入上传时，仍应使用原任务，不能通过预检失败的新记录绕过文件校验
    if (record.retryOf && !entry.attempted) continue;
    try {
      await access(retryPath(id, entry.name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      failed.push(entry);
    }
  }
  const targets = names === undefined ? failed : names.map((name) =>
    failed.find((entry) => entry.name === name) ?? invalid('只能重试原任务中明确失败的渠道'),
  );
  if (!targets.length) invalid('没有可重试的失败渠道');
  return targets;
}

/** 以应用与渠道为粒度持锁，心跳停止两分钟后允许回收 */
export async function acquirePublishLock(app: string, name: string, controller: AbortController) {
  const dir = path.join(getConfigRoot(), 'locks');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const key = createHash('sha256').update(JSON.stringify([app, name])).digest('hex');
  try {
    return await lockfile.lock(path.join(dir, key), {
      realpath: false, stale: 120_000, update: 10_000, retries: 0,
      onCompromised: () => controller.abort(),
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ELOCKED') throw err;
    throw new ApkpubError({
      code: ErrorCode.PUBLISH_LOCKED, channel: name, message: '该应用渠道已有发布任务，请先查询状态', retryable: false,
    });
  }
}
