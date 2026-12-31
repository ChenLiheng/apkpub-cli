import { ApkSnapshots } from './ApkSnapshots.js';
import { v7 as uuidv7 } from 'uuid';
import { fileSha256 } from '../utils/files.js';
import { acquirePublishLock, claimRetry, retryTargets, saveHistory, type HistoryEntry } from './history.js';
import pLimit from 'p-limit';
import type { AppConfig } from '../config/schema.js';
import type { Channel } from '../channels/Channel.js';
import { checkPackageMatch, checkSubmittable, checkVersion } from './versionCheck.js';
import { TaskLauncher } from './TaskLauncher.js';
import {
  aggregateResults,
  channelResultFromError,
  type ChannelResult,
  type PublishResult,
} from './result.js';
import { writeAuditLog } from '../config/store.js';
import { logger } from '../utils/logger.js';
import { ApkpubError, ErrorCode } from '../errors/ApkpubError.js';
import { parseApk, type ApkInfo } from '../apk/ApkParser.js';

/** 取消时抛出统一的「操作已取消」错误 */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new ApkpubError({ code: ErrorCode.TIMEOUT, message: '操作已取消', retryable: false });
  }
}

/** 创建按文件路径缓存的 APK 解析函数：单文件发布到多个渠道时只解析一次，每个渠道拿到独立副本 */
function createCachedParser(): (filePath: string) => Promise<ApkInfo> {
  const cache = new Map<string, Promise<ApkInfo>>();
  return async (filePath) => {
    let pending = cache.get(filePath);
    if (!pending) {
      pending = parseApk(filePath);
      // 解析失败不缓存，交由各渠道各自报错
      pending.catch(() => cache.delete(filePath));
      cache.set(filePath, pending);
    }
    // 返回副本，避免某个渠道修改后影响其他渠道
    return { ...(await pending) };
  };
}

export interface DispatchOptions {
  appConfig: AppConfig;
  channels: Channel[];
  apkPath: string;
  updateDesc: string;
  dryRun?: boolean;
  strictPreflight?: boolean;
  retryOf?: string;
  parallel?: number;
  signal?: AbortSignal;
  onChannelProgress?: (channel: string, step: string, percent?: number) => void;
}

/** 分发编排器 */
export class Dispatcher {
  async dispatch(options: DispatchOptions): Promise<PublishResult> {
    const { appConfig, channels, apkPath, updateDesc, dryRun, parallel = 1, signal = AbortSignal.timeout(86_400_000) } = options;
    if (!channels.length || new Set(channels.map((channel) => channel.name)).size !== channels.length) {
      throw new ApkpubError({ code: ErrorCode.INVALID_ARGUMENT, message: '发布渠道为空或重复', retryable: false });
    }
    const limit = pLimit(Math.max(1, parallel));
    const cachedParseApk = createCachedParser();

    const appId = appConfig.applicationId;
    const { retryOf } = options;
    const previous = retryOf === undefined
      ? undefined
      : await retryTargets(appId, retryOf, channels.map((c) => c.name));
    const started = Date.now();
    const publishId = uuidv7({ msecs: started });
    const startedAt = new Date(started).toISOString();
    const snapshots = new ApkSnapshots(!!dryRun);
    const hashes = new Map<string, Promise<string>>();
    const entries: HistoryEntry[] = channels.map(({ name }) => ({ name, status: 'unknown' }));
    const controllers = new Set<AbortController>();
    const cancelAll = () => {
      for (const controller of controllers) controller.abort();
    };
    const releases = new Map<number, () => Promise<void>>();
    const releaseChannel = async (index: number) => {
      const release = releases.get(index);
      if (!release) return;
      releases.delete(index);
      await release().catch(() => logger.warn(channels[index].name, '发布锁释放失败'));
    };

    // 入队时复制状态，按完成顺序原子替换。写入失败不阻塞后续快照。
    let pending = Promise.resolve();
    const persist = (completed: boolean) => {
      const snapshot = entries.map((entry) => ({ ...entry }));
      const durationMs = Date.now() - started;
      const write = pending.then(() => saveHistory({
        publishId, appId, startedAt, retryOf, completed, durationMs, results: snapshot,
      }));
      pending = write.catch(() => undefined);
      return write;
    };

    const audit = async (result: ChannelResult, versionCode?: number) => {
      if (dryRun || result.status === 'skipped') return;
      await writeAuditLog({
        action: 'publish', publishId, appId, channels: [result.name], versionCode, result: result.status,
      }).catch((err: unknown) => {
        logger.warn(result.name, `审计日志写入失败: ${err instanceof Error ? err.message : String(err)}`);
      });
    };

    type Ready = {
      signal: AbortSignal;
      verify: () => Promise<void>;
      upload: () => Promise<ChannelResult>;
    };
    const prepare = async (channel: Channel, index: number): Promise<Ready | ChannelResult> => {
      const { name, label } = channel;
      const chConfig = appConfig.channels.find((c) => c.name === name);
      if (!chConfig?.enable) return { name, label, status: 'skipped', skipReason: 'disabled' };
      const controller = new AbortController();
      const taskSignal = controller.signal;
      controllers.add(controller);
      if (signal.aborted) controller.abort();
      const launcher = new TaskLauncher({
        channel, channelConfig: chConfig, apkPath, enableChannel: appConfig.enableChannel, parseApk: cachedParseApk,
      });
      try {
        throwIfAborted(taskSignal);
        if (!dryRun) {
          releases.set(index, await acquirePublishLock(appId, name, controller));
          // 排队期间其他进程可能已完成同一条重试，持锁后再次核对
          if (retryOf) await retryTargets(appId, retryOf, [name]);
        }
        const config = await launcher.resolveConfig(appId);
        const source = await launcher.selectFile();
        const { filePath, verify } = await snapshots.get(source);
        const apkInfo = await launcher.prepare(filePath);
        logger.debug(name, `已选择 ${source}：${apkInfo.applicationId} ${apkInfo.versionName}(${apkInfo.versionCode})`);
        checkPackageMatch(apkInfo, appId);
        const entry = entries[index];
        entry.versionCode = apkInfo.versionCode;
        if (!dryRun || previous) {
          const hash = hashes.get(filePath) ?? fileSha256(filePath);
          hashes.set(filePath, hash);
          entry.sha256 = await hash;
          const expected = previous?.[index].sha256;
          if (expected && expected !== entry.sha256) {
            throw new ApkpubError({ code: ErrorCode.INVALID_ARGUMENT, message: '重试 APK 与原任务不一致' });
          }
        }
        throwIfAborted(taskSignal);
        if (channel.getMarketState) {
          const state = await channel.getMarketState(appId, config, { signal: taskSignal, refresh: true });
          logger.debug(name, state
            ? `线上状态 ${state.reviewState}，版本 ${state.versionUnavailable ? '未知（由市场服务端校验）' : `${state.lastVersionName}(${state.lastVersionCode})`}`
            : '未返回线上状态');
          checkVersion(apkInfo, state, name);
          checkSubmittable(state, name);
        }
        throwIfAborted(taskSignal);
        await channel.preflight?.({ apkInfo, filePath, config });
        await verify();
        throwIfAborted(taskSignal);
        if (dryRun) {
          logger.info(name, `[dry-run] 预检通过，将上传 ${apkInfo.versionName}(${apkInfo.versionCode})`);
          return { name, label, status: 'dry_run' };
        }
        const upload = async (): Promise<ChannelResult> => {
          try {
            throwIfAborted(taskSignal);
            await verify();
            throwIfAborted(taskSignal);
            const undoClaim = retryOf ? await claimRetry(retryOf, name, publishId) : undefined;
            if (taskSignal.aborted) {
              await undoClaim?.();
              throwIfAborted(taskSignal);
            }
            // 最后一次取消检查与调用上传之间不能再有异步操作
            entry.attempted = true;
            const result = await channel.upload({
              apkInfo, filePath, desc: updateDesc, config,
              onProgress: ({ step, percent }) => options.onChannelProgress?.(name, step, percent),
              signal: taskSignal,
            });
            return { name, label, status: 'success', downloadUrl: result.downloadUrl };
          } catch (err) {
            return channelResultFromError(name, label, err);
          }
        };
        return { signal: taskSignal, verify, upload };
      } catch (err) {
        return channelResultFromError(name, label, err);
      }
    };

    const finish = async (result: ChannelResult, index: number) => {
      if (result.error) logger.error(result.name, result.error.message);
      if (result.status !== 'dry_run') {
        entries[index] = {
          ...entries[index], status: result.status, skipReason: result.skipReason,
          code: result.error?.code, retryable: result.retryable,
        };
        if (!dryRun) {
          try {
            await persist(false);
            await releaseChannel(index);
          } catch {
            logger.warn(result.name, `中间结果保存失败，任务结束时将再次写入：${publishId}`);
          }
          await audit(result, entries[index].versionCode);
        }
      }
      return result;
    };

    try {
      signal.addEventListener('abort', cancelAll, { once: true });
      // 先写入未完成记录，异常中断时不能据此自动重试
      if (!dryRun) await persist(false);
      let results: ChannelResult[];
      if (options.strictPreflight && !dryRun) {
        const prepared = await Promise.all(channels.map((channel, i) => limit(() => prepare(channel, i))));
        // 等所有异步复核结束，再同步检查取消信号，避免较早完成的渠道在等待期间失效
        const checked = await Promise.all(prepared.map((item, i) => limit(async () => {
          if ('status' in item) return item;
          try {
            await item.verify();
            return item;
          } catch (err) {
            return channelResultFromError(channels[i].name, channels[i].label, err);
          }
        })));
        const ready = checked.map((item, i) => {
          if ('status' in item) return item;
          try {
            throwIfAborted(item.signal);
            return item;
          } catch (err) {
            return channelResultFromError(channels[i].name, channels[i].label, err);
          }
        });
        const blocked = ready.some((item) => 'status' in item);
        results = await Promise.all(ready.map((item, i) => limit(async () => {
          if ('status' in item) return finish(item, i);
          const { name, label } = channels[i];
          if (blocked) return finish({ name, label, status: 'skipped', skipReason: 'strict_preflight_blocked' }, i);
          return finish(await item.upload(), i);
        })));
      } else {
        results = await Promise.all(channels.map((channel, i) => limit(async () => {
          const item = await prepare(channel, i);
          return finish('status' in item ? item : await item.upload(), i);
        })));
      }
      if (!dryRun) await persist(true).catch(() => logger.warn('history', `发布结果保存失败，请核对任务 ${publishId}`));
      return {
        ...aggregateResults(results, dryRun), publishId, retryOf, startedAt, durationMs: Date.now() - started,
      };
    } finally {
      signal.removeEventListener('abort', cancelAll);
      await Promise.all([...releases.keys()].map(releaseChannel));
      await snapshots.dispose();
    }
  }
}
