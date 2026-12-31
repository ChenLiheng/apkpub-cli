import * as history from './history.js';
import { listHistory, retryTargets } from './history.js';
import { unknownSubmission } from '../channels/submit.js';
import { getExitCode } from './result.js';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Channel } from '../channels/Channel.js';
import type { AppConfig } from '../config/schema.js';
import { parseApk } from '../apk/ApkParser.js';
import { writeAuditLog } from '../config/store.js';
import { createCustomChannel } from '../channels/custom/index.js';
import { Dispatcher } from './Dispatcher.js';

vi.mock('../apk/ApkParser.js', () => ({ parseApk: vi.fn() }));
vi.mock('../config/store.js', () => ({ writeAuditLog: vi.fn(), getConfigRoot: () => testRoot }));
const testRoot = path.join(tmpdir(), randomUUID());

const APP_ID = 'com.example.app';
let apkPath: string;

beforeAll(() => {
  apkPath = path.join(tmpdir(), `dispatcher-${randomUUID()}.apk`);
  writeFileSync(apkPath, Buffer.from('fake apk'));
});

afterAll(() => {
  rmSync(testRoot, { recursive: true, force: true });
  rmSync(apkPath, { force: true });
});

beforeEach(() => {
  vi.mocked(parseApk).mockReset().mockImplementation(async (filePath) => ({
    filePath,
    applicationId: APP_ID,
    versionCode: 2,
    versionName: '1.1',
    size: 8,
  }));
  vi.mocked(writeAuditLog).mockReset().mockResolvedValue(undefined);
});

function makeChannel(name: string, upload: Channel['upload'] = async () => ({ message: 'ok' })): Channel {
  return {
    name,
    label: name,
    type: 'market',
    fileNameIdentify: name.toUpperCase(),
    credentialSchema: { parse: (v: unknown) => v } as never,
    upload,
  };
}

function makeAppConfig(names: string[]): AppConfig {
  return {
    schemaVersion: 1,
    name: '示例',
    applicationId: APP_ID,
    createTime: 0,
    enableChannel: false,
    channels: names.map((name) => ({ name, type: 'market' as const, enable: true, params: [] })),
    extension: {},
  } as AppConfig;
}

describe('Dispatcher', () => {
  it('上传成功后审计日志写入失败，渠道仍记为成功', async () => {
    vi.mocked(writeAuditLog).mockRejectedValue(new Error('EACCES'));
    const result = await new Dispatcher().dispatch({
      appConfig: makeAppConfig(['a']),
      channels: [makeChannel('a')],
      apkPath,
      updateDesc: '更新',
    });
    expect(result.results[0].status).toBe('success');
    expect(result.ok).toBe(true);
  });

  it('上传失败时审计日志写入失败不掩盖原始错误', async () => {
    vi.mocked(writeAuditLog).mockRejectedValue(new Error('EACCES'));
    const result = await new Dispatcher().dispatch({
      appConfig: makeAppConfig(['a']),
      channels: [
        makeChannel('a', async () => {
          throw new Error('上传炸了');
        }),
      ],
      apkPath,
      updateDesc: '更新',
    });
    expect(result.results[0]).toMatchObject({ status: 'failed', error: { message: '上传炸了' } });
  });

  it('单文件发布到多个渠道时 APK 只解析一次', async () => {
    const result = await new Dispatcher().dispatch({
      appConfig: makeAppConfig(['a', 'b', 'c']),
      channels: [makeChannel('a'), makeChannel('b'), makeChannel('c')],
      apkPath,
      updateDesc: '更新',
      parallel: 3,
    });
    expect(result.summary.success).toBe(3);
    expect(parseApk).toHaveBeenCalledTimes(1);
  });

  it('每个渠道拿到独立的 ApkInfo 副本', async () => {
    const seen: unknown[] = [];
    const record: Channel['upload'] = async (ctx) => {
      seen.push(ctx.apkInfo);
      return { message: 'ok' };
    };
    await new Dispatcher().dispatch({
      appConfig: makeAppConfig(['a', 'b']),
      channels: [makeChannel('a', record), makeChannel('b', record)],
      apkPath,
      updateDesc: '更新',
      parallel: 2,
    });
    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toBe(seen[1]);
    expect(seen[0]).toEqual(seen[1]);
  });

  it('信号已取消时不调用上传', async () => {
    const upload = vi.fn(async () => ({ message: 'ok' }));
    const controller = new AbortController();
    controller.abort();
    const result = await new Dispatcher().dispatch({
      appConfig: makeAppConfig(['a']),
      channels: [makeChannel('a', upload)],
      apkPath,
      updateDesc: '更新',
      signal: controller.signal,
    });
    expect(upload).not.toHaveBeenCalled();
    expect(result.results[0]).toMatchObject({ status: 'failed', error: { code: 'TIMEOUT' } });
  });

  it('把取消信号传给 getMarketState', async () => {
    const getMarketState = vi.fn(async () => ({
      reviewState: 'online' as const,
      enableSubmit: true,
      lastVersionCode: 1,
      lastVersionName: '1.0',
    }));
    const controller = new AbortController();
    await new Dispatcher().dispatch({
      appConfig: makeAppConfig(['a']),
      channels: [{ ...makeChannel('a'), getMarketState }],
      apkPath,
      updateDesc: '更新',
      signal: controller.signal,
    });
    expect(getMarketState).toHaveBeenCalledWith(APP_ID, expect.any(Object), { signal: expect.any(AbortSignal), refresh: true });
  });
});

it('直接分发重复渠道时在上传前拒绝', async () => {
  const upload = vi.fn();
  const channel = makeChannel('a', upload);
  await expect(new Dispatcher().dispatch({
    appConfig: makeAppConfig(['a']), channels: [channel, channel], apkPath, updateDesc: '更新',
  })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  expect(upload).not.toHaveBeenCalled();
});

it('预检按渠道检查实际模板，成功和失败均不写正式发布审计', async () => {
  const appConfig = makeAppConfig([]);
  const channels = ['valid', 'missing', 'invalid'].map((name) => {
    const config = {
      name, type: 'custom' as const, uploadType: 'http' as const, enable: true, params: [],
      uploadUrl: name === 'missing' ? undefined : 'https://example.com/{objectKey}',
      objectKeyTemplate: '{fileName}', downloadUrlTemplate: name === 'invalid' ? '../{fileName}' : '{objectKey}',
    };
    appConfig.channels.push(config);
    return { ...createCustomChannel(config), upload: vi.fn() };
  });
  const result = await new Dispatcher().dispatch({ appConfig, channels, apkPath, updateDesc: '更新', dryRun: true });
  expect(result.results.map((r) => r.error?.code ?? r.status)).toEqual(['dry_run', 'CONFIG_INVALID', 'INVALID_ARGUMENT']);
  for (const channel of channels) expect(channel.upload).not.toHaveBeenCalled();
  expect(writeAuditLog).not.toHaveBeenCalled();
});

describe('发布生命周期', () => {
  const dispatch = (channels: Channel[], extra = {}) => new Dispatcher().dispatch({
    appConfig: makeAppConfig(channels.map((ch) => ch.name)), channels, apkPath, updateDesc: '更新', ...extra,
  });

  it('严格模式等待异步预检，失败时不上传，普通模式仍隔离失败', async () => {
    const upload = vi.fn(async () => ({ message: 'ok' }));
    const channels = [makeChannel('ready', upload), {
      ...makeChannel('blocked', upload),
      preflight: async () => { throw new Error('预检失败'); },
    }];
    const result = await dispatch(channels, { strictPreflight: true, parallel: 1 });
    expect(result.results.map((r) => r.status)).toEqual(['skipped', 'failed']);
    expect(upload).not.toHaveBeenCalled();
    expect(getExitCode(result)).toBe(5);
    expect((await dispatch(channels)).results.map((r) => r.status)).toEqual(['success', 'failed']);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('严格模式预检通过后复用解析结果和市场状态', async () => {
    const events: string[] = [];
    const channels = ['one', 'two'].map((name) => ({
      ...makeChannel(name, async () => { events.push('upload'); return {}; }),
      getMarketState: async () => { events.push('query'); return undefined; },
    }));
    expect((await dispatch(channels, { strictPreflight: true })).ok).toBe(true);
    expect(events).toEqual(['query', 'query', 'upload', 'upload']);
    expect(parseApk).toHaveBeenCalledTimes(1);
  });

  it('同应用同渠道并发互斥，不同渠道可独立发布，结束后释放', async () => {
    const inner = makeChannel('locked');
    const outer = makeChannel('locked', async () => {
      const conflict = await dispatch([inner]);
      expect(conflict.results[0].error?.code).toBe('PUBLISH_LOCKED');
      expect((await dispatch([makeChannel('free')])).ok).toBe(true);
      return {};
    });
    expect((await dispatch([outer])).ok).toBe(true);
    expect((await dispatch([inner])).ok).toBe(true);
  });

  it('结果未知不算成功，历史不记录地址、错误详情或描述，重试只选择明确失败项', async () => {
    const result = await dispatch([
      makeChannel('sent', async () => ({ downloadUrl: 'https://example.com?token=DUMMY' })),
      makeChannel('uncertain', async () => { throw unknownSubmission('uncertain'); }),
      makeChannel('rejected', async () => { throw new Error('业务错误'); }),
    ], { updateDesc: 'DUMMY' });
    expect(result.summary).toEqual({ total: 3, success: 1, failed: 1, unknown: 1, skipped: 0 });
    expect(result.results[1]).toMatchObject({ status: 'unknown', retryable: false });
    expect(getExitCode(result)).toBe(4);
    const [record] = await listHistory({ id: result.publishId });
    expect(JSON.stringify(record)).not.toMatch(/DUMMY|业务错误/);
    expect(record.completed).toBe(true);
    const targets = await retryTargets(APP_ID, record.publishId);
    expect(targets.map((c) => c.name)).toEqual(['rejected']);
    for (const name of ['sent', 'uncertain', 'missing']) {
      await expect(retryTargets(APP_ID, record.publishId, [name])).rejects.toThrow();
    }
    await expect(retryTargets('other', record.publishId)).rejects.toThrow();
    const retry = await dispatch([makeChannel('rejected')], { retryOf: record.publishId });
    expect(retry.ok).toBe(true);
    expect(retry.publishId).not.toBe(result.publishId);
    expect(retry.retryOf).toBe(record.publishId);
    await expect(retryTargets(APP_ID, record.publishId)).rejects.toThrow();
  });

  it('不同 APK 不允许按原记录重试', async () => {
    const old = await dispatch([makeChannel('pin', async () => { throw new Error('失败'); })]);
    const other = apkPath + '.other';
    writeFileSync(other, 'changed');
    try {
      const upload = vi.fn();
      const retry = await dispatch([makeChannel('pin', upload)], { apkPath: other, retryOf: old.publishId });
      expect(retry.results[0].error?.code).toBe('INVALID_ARGUMENT');
      await expect(retryTargets(APP_ID, retry.publishId!)).rejects.toThrow();
      expect(await retryTargets(APP_ID, old.publishId!)).toHaveLength(1);
      expect(upload).not.toHaveBeenCalled();
    } finally {
      rmSync(other, { force: true });
    }
  });

  it('预检不产生正式发布历史，非法 ID 和条数被拒绝', async () => {
    const result = await dispatch([makeChannel('preview')], { dryRun: true });
    await expect(listHistory({ id: result.publishId })).rejects.toThrow();
    await expect(listHistory({ id: '../bad' })).rejects.toThrow();
    await expect(listHistory({ limit: 101 })).rejects.toThrow();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });
});

it('预检期间 APK 被替换时拒绝上传', async () => {
  const file = apkPath + '.mutated';
  writeFileSync(file, 'a');
  const upload = vi.fn();
  try {
    const result = await new Dispatcher().dispatch({
      appConfig: makeAppConfig(['test']), apkPath: file, updateDesc: '更新', strictPreflight: true,
      channels: [{ ...makeChannel('test', upload), preflight: () => writeFileSync(file, 'different') }],
    });
    expect(result.results[0].error?.code).toBe('INVALID_ARGUMENT');
    expect(upload).not.toHaveBeenCalled();
  } finally {
    rmSync(file, { force: true });
  }
});

describe('中断与恢复', () => {
  const run = (channels: Channel[], options = {}) => new Dispatcher().dispatch({
    appConfig: makeAppConfig(channels.map((channel) => channel.name)),
    channels, apkPath, updateDesc: '更新', ...options,
  });

  it('占用重试记录后立即取消，未调用上传时原任务仍可重试', async () => {
    const channel = makeChannel('cancel-retry', async () => { throw new Error('失败'); });
    const original = await run([channel]);
    const controller = new AbortController();
    const claim = history.claimRetry;
    const spy = vi.spyOn(history, 'claimRetry').mockImplementationOnce(async (...args) => {
      const release = await claim(...args);
      controller.abort();
      return release;
    });
    try {
      const upload = vi.fn();
      const retry = await run([makeChannel(channel.name, upload)], {
        retryOf: original.publishId, signal: controller.signal,
      });
      expect(retry.results[0].error?.code).toBe('TIMEOUT');
      expect(upload).not.toHaveBeenCalled();
      expect(await retryTargets(APP_ID, original.publishId!)).toHaveLength(1);
      await expect(retryTargets(APP_ID, retry.publishId!)).rejects.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it('后续渠道执行期间，可读到已落盘的结果，已完成渠道不再占锁', async () => {
    const fast = makeChannel('fast');
    const slow = makeChannel('slow', async () => {
      const active = (await listHistory()).find((r) => !r.completed && r.results[0].name === 'fast');
      expect(active?.results.map((r) => r.status)).toEqual(['success', 'failed', 'unknown']);
      await expect(retryTargets(APP_ID, active!.publishId)).rejects.toThrow();
      expect((await run([fast])).ok).toBe(true);
      return {};
    });
    const result = await run([fast, makeChannel('rejected', async () => { throw new Error('失败'); }), slow]);
    expect(result.results[2].status).toBe('success');
  });

  it('并行完成的快照按顺序写入，同一任务不会并发覆盖', async () => {
    const save = history.saveHistory;
    const writes: number[] = [];
    let active = 0;
    let peak = 0;
    const spy = vi.spyOn(history, 'saveHistory').mockImplementation(async (record) => {
      peak = Math.max(peak, ++active);
      writes.push(record.results.filter((r) => r.status === 'success').length);
      await new Promise((resolve) => setTimeout(resolve, 5));
      await save(record);
      active--;
    });
    try {
      const result = await run(['a', 'b', 'c'].map((name) => makeChannel(name)), { parallel: 3 });
      expect(peak).toBe(1);
      expect(writes).toEqual([0, 1, 2, 3, 3]);
      const [record] = await listHistory({ id: result.publishId });
      expect(record.completed).toBe(true);
      expect(record.results.map((r) => r.status)).toEqual(['success', 'success', 'success']);
    } finally {
      spy.mockRestore();
    }
  });

  it('严格预检阻断的渠道有明确原因，仅失败目标可重试', async () => {
    const blocked = { ...makeChannel('bad'), preflight: () => { throw new Error('失败'); } };
    const result = await run([makeChannel('ok'), blocked], { strictPreflight: true });
    expect(result.results[0]).toMatchObject({ status: 'skipped', skipReason: 'strict_preflight_blocked' });
    const [record] = await listHistory({ id: result.publishId });
    expect(record.results[0]).toMatchObject({ skipReason: 'strict_preflight_blocked' });
    expect((await retryTargets(APP_ID, record.publishId)).map((r) => r.name)).toEqual(['bad']);
  });
});

describe('上传文件与严格预检边界', () => {
  it('进入渠道后原文件被覆盖，解析、摘要和两路上传仍共用同一份快照', async () => {
    const source = apkPath + '.build.apk';
    writeFileSync(source, 'original');
    const seen: string[] = [];
    const payloads: string[] = [];
    let bothStarted!: () => void;
    const uploading = new Promise<void>((resolve) => { bothStarted = resolve; });
    const upload: Channel['upload'] = async ({ filePath }) => {
      seen.push(filePath);
      if (seen.length === 2) bothStarted();
      await uploading;
      writeFileSync(source, 'rebuilt');
      payloads.push(readFileSync(filePath, 'utf8'));
      return {};
    };
    try {
      const result = await new Dispatcher().dispatch({
        appConfig: makeAppConfig(['a', 'b']), channels: [makeChannel('a', upload), makeChannel('b', upload)],
        apkPath: source, updateDesc: '测试', parallel: 2, strictPreflight: true,
      });
      expect(payloads).toEqual(['original', 'original']);
      expect(new Set(seen).size).toBe(1);
      expect(seen[0]).not.toBe(source);
      expect(path.basename(seen[0])).toBe(path.basename(source));
      expect(parseApk).toHaveBeenCalledWith(seen[0]);
      expect(parseApk).toHaveBeenCalledTimes(1);
      const [record] = await listHistory({ id: result.publishId });
      const digest = createHash('sha256').update('original').digest('hex');
      expect(record.results.map((r) => r.sha256)).toEqual([digest, digest]);
      expect(existsSync(seen[0])).toBe(false);
    } finally {
      rmSync(source, { force: true });
    }
  });

  it('严格预检等待其他渠道期间首个锁失效，全部渠道都不上传', async () => {
    let first: AbortController | undefined;
    const acquire = history.acquirePublishLock;
    const spy = vi.spyOn(history, 'acquirePublishLock').mockImplementation(async (app, name, controller) => {
      if (name === 'a') first = controller;
      return acquire(app, name, controller);
    });
    const upload = vi.fn(async () => ({}));
    try {
      const result = await new Dispatcher().dispatch({
        appConfig: makeAppConfig(['a', 'b']), apkPath, updateDesc: '测试', strictPreflight: true,
        channels: [makeChannel('a', upload), { ...makeChannel('b', upload), preflight: () => first!.abort() }],
      });
      expect(upload).not.toHaveBeenCalled();
      expect(result.results.map((r) => r.status)).toEqual(['failed', 'skipped']);
    } finally {
      spy.mockRestore();
    }
  });
});

it('严格模式集中复核不同文件，先完成预检的文件失效时其他渠道也不上传', async () => {
  const dir = path.join(testRoot, 'apks');
  mkdirSync(dir, { recursive: true });
  const a = path.join(dir, 'first.apk');
  const b = path.join(dir, 'second.apk');
  writeFileSync(a, 'original');
  writeFileSync(b, 'other');
  const upload = vi.fn(async () => ({}));
  const result = await new Dispatcher().dispatch({
    appConfig: { ...makeAppConfig(['first', 'second']), enableChannel: true },
    channels: [
      makeChannel('first', upload),
      { ...makeChannel('second', upload), preflight: () => writeFileSync(a, 'changed') },
    ],
    apkPath: dir, updateDesc: '更新', strictPreflight: true, parallel: 1,
  });
  expect(upload).not.toHaveBeenCalled();
  expect(result.results[0].error?.code).toBe('INVALID_ARGUMENT');
  expect(result.results[1].skipReason).toBe('strict_preflight_blocked');
  for (const [file] of vi.mocked(parseApk).mock.calls) expect(existsSync(file)).toBe(false);
  expect(readFileSync(b, 'utf8')).toBe('other');
});

it('仅预检不复制 APK，正式上传抛错也会清理快照', async () => {
  const options = {
    appConfig: makeAppConfig(['cdn']), apkPath, updateDesc: '更新',
    channels: [makeChannel('cdn', async () => { throw new Error('提交失败'); })],
  };
  await new Dispatcher().dispatch({ ...options, dryRun: true });
  expect(parseApk).toHaveBeenCalledWith(apkPath);
  const result = await new Dispatcher().dispatch(options);
  expect(result.ok).toBe(false);
  const [snapshot] = vi.mocked(parseApk).mock.calls[1];
  expect(snapshot).not.toBe(apkPath);
  expect(existsSync(path.dirname(snapshot))).toBe(false);
});
