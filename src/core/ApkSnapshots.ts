import { constants } from 'node:fs';
import { chmod, copyFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApkpubError, ErrorCode } from '../errors/ApkpubError.js';
import { logger } from '../utils/logger.js';

async function identity(file: string): Promise<string> {
  const info = await stat(file, { bigint: true });
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

export interface PreparedApk {
  filePath: string;
  verify: () => Promise<void>;
}

/** 每次分发独享，按源路径合并并发复制；文件名保留给市场接口和路径模板 */
export class ApkSnapshots {
  private readonly files = new Map<string, Promise<PreparedApk>>();
  private readonly directories = new Set<string>();

  constructor(private readonly dryRun: boolean) {}

  get(source: string): Promise<PreparedApk> {
    const key = path.resolve(source);
    let pending = this.files.get(key);
    if (!pending) {
      pending = this.create(key);
      this.files.set(key, pending);
    }
    return pending;
  }

  private async create(source: string): Promise<PreparedApk> {
    const original = await identity(source);
    let filePath = source;
    if (!this.dryRun) {
      const dir = await mkdtemp(path.join(tmpdir(), 'apkpub-snapshot-'));
      this.directories.add(dir);
      filePath = path.join(dir, path.basename(source));
      // 优先使用写时复制，不支持时由系统执行普通复制，不能使用硬链接
      await copyFile(source, filePath, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      await chmod(filePath, 0o400);
    }
    const snapshot = this.dryRun ? original : await identity(filePath);
    const verify = async () => {
      if (await identity(source) !== original || (!this.dryRun && await identity(filePath) !== snapshot)) {
        throw new ApkpubError({ code: ErrorCode.INVALID_ARGUMENT, message: '预检期间 APK 已变更，请重新发布' });
      }
    };
    await verify();
    return { filePath, verify };
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.directories].map((dir) =>
      rm(dir, { recursive: true, force: true }).catch(() => logger.warn('publish', '临时 APK 快照清理失败')),
    ));
  }
}
