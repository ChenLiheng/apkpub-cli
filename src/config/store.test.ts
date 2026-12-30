import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readdirSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig, saveConfig, exportConfig } from './store.js';
import { ErrorCode } from '../errors/ApkpubError.js';

describe('loadConfig', () => {
  const originalHome = process.env.HOME;
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'apkpub-home-'));
    process.env.HOME = home;
    mkdirSync(path.join(home, '.apkpub', 'apps'), { recursive: true });
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('原子替换配置并保留私有权限，失败后清理临时文件', async () => {
    const apps = path.join(home, '.apkpub', 'apps');
    const config = {
      schemaVersion: 1, applicationId: 'app', name: '旧', createTime: 1,
      enableChannel: true, channels: [], extension: { urls: { cdn: 'https://example.com/?token=DUMMY' } },
    };
    await saveConfig(config);
    const file = path.join(apps, 'app.json');
    const old = statSync(file);
    await saveConfig({ ...config, name: '新' });
    expect(statSync(file).ino).not.toBe(old.ino);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect((await loadConfig('app')).name).toBe('新');
    expect(await exportConfig('app')).not.toContain('DUMMY');
    expect(await exportConfig('app', { includeSecrets: true })).toContain('DUMMY');
    mkdirSync(path.join(apps, 'blocked.json'));
    await expect(saveConfig({ ...config, applicationId: 'blocked' })).rejects.toThrow();
    expect(readdirSync(apps).sort()).toEqual(['app.json', 'blocked.json']);
  });

  it('配置文件 JSON 损坏时抛 CONFIG_INVALID', async () => {
    writeFileSync(path.join(home, '.apkpub', 'apps', 'com.example.app.json'), '{ not json');
    await expect(loadConfig('com.example.app')).rejects.toMatchObject({ code: ErrorCode.CONFIG_INVALID });
  });

  it('配置文件不存在时抛 CONFIG_NOT_FOUND', async () => {
    await expect(loadConfig('com.missing.app')).rejects.toMatchObject({ code: ErrorCode.CONFIG_NOT_FOUND });
  });
});
