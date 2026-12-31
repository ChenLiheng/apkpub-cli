import { v7 as uuidv7 } from 'uuid';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile, readFile, readdir, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acquirePublishLock, claimRetry, listHistory, retryTargets, saveHistory, type HistoryRecord } from './history.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, readFile: vi.fn(original.readFile) };
});

let home: string;
vi.mock('../config/store.js', () => ({ getConfigRoot: () => home }));

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'apkpub-history-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function makeRecord(appId = 'app'): HistoryRecord {
  return {
    appId, startedAt: new Date().toISOString(), publishId: randomUUID(), completed: true, durationMs: 1,
    results: [{ name: 'cdn', status: 'failed' }],
  };
}

it('跨进程竞争同一把锁，过期锁可以回收', async () => {
  const acquire = () => acquirePublishLock('app', 'cdn', new AbortController());
  const release = await acquire();
  const dir = path.join(home, 'locks');
  const [filename] = await readdir(dir);
  const file = path.join(dir, filename);
  try {
    const outcome = execFileSync(process.execPath, ['-e', `
      const lock = require('proper-lockfile');
      lock.lock(process.argv[1], { realpath: false, stale: 120000 })
        .then(release => release()).catch(err => process.stdout.write(err.code));
    `, file.slice(0, -'.lock'.length)], { encoding: 'utf8' });
    expect(outcome).toBe('ELOCKED');
    const other = await acquirePublishLock('another', 'cdn', new AbortController());
    await other();
  } finally {
    await release();
  }
  await mkdir(file);
  await utimes(file, new Date(0), new Date(0));
  const reclaimed = await acquire();
  await reclaimed();
  expect(await readdir(dir)).toEqual([]);
});

it('历史按包名、时间和条数筛选，跳过损坏记录，磁盘权限和内容仅限必要字段', async () => {
  expect(await listHistory()).toEqual([]);
  const older = { ...makeRecord(), startedAt: new Date(0).toISOString() };
  const latest = { ...makeRecord(), secret: 'DUMMY', results: [{ name: 'cdn', status: 'failed' as const, url: 'DUMMY' }] };
  await saveHistory(older);
  await saveHistory(latest);
  await saveHistory(makeRecord('other'));
  const dir = path.join(home, 'history');
  const file = path.join(dir, latest.publishId + '.json');
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(await readFile(file, 'utf8')).not.toContain('DUMMY');
  await writeFile(path.join(dir, randomUUID() + '.json'), 'bad');
  const records = await listHistory({ app: 'app', limit: 1 });
  expect(records.map((record) => record.publishId)).toEqual([latest.publishId]);
});

it('未完成、跳过和结果未知的记录不能触发重试', async () => {
  const record = makeRecord();
  await saveHistory({ ...record, completed: false });
  await expect(retryTargets('app', record.publishId)).rejects.toThrow(/未完成/);
  await saveHistory({ ...record, results: [
    { name: 'cdn', status: 'skipped' }, { name: 'mi', status: 'unknown' },
  ] });
  await expect(retryTargets('app', record.publishId)).rejects.toThrow(/没有可重试/);
});

it('并发重试只能占用一次，不影响同一任务的其他渠道', async () => {
  const record = makeRecord();
  record.results.push({ name: 'other', status: 'failed' });
  await saveHistory(record);
  const claims = await Promise.allSettled([1, 2].map(() => claimRetry(record.publishId, 'cdn', randomUUID())));
  expect(claims.filter((claim) => claim.status === 'fulfilled')).toHaveLength(1);
  expect((await retryTargets('app', record.publishId)).map((r) => r.name)).toEqual(['other']);
});

it('新任务按时间倒序读取，匹配到指定条数后停止读取正文', async () => {
  for (let i = 1; i <= 5; i++) {
    await saveHistory({
      ...makeRecord(i === 5 ? 'other' : 'app'),
      publishId: uuidv7({ msecs: i }), startedAt: new Date(i).toISOString(),
    });
  }
  vi.mocked(readFile).mockClear();
  const records = await listHistory({ limit: 2, app: 'app' });
  expect(records.map((r) => Date.parse(r.startedAt))).toEqual([4, 3]);
  expect(readFile).toHaveBeenCalledTimes(3);
});
