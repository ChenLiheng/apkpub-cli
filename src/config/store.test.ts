import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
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

  it('保存规范化后的渠道名与文件标识，磁盘内容与重新加载结果一致', async () => {
    await saveConfig({
      schemaVersion: 1, applicationId: 'demo', name: '示例', createTime: 1, enableChannel: true, extension: {},
      channels: [
        { type: 'market', name: ' huawei ', enable: true, params: [] },
        {
          type: 'custom', name: ' cdn ', fileNameIdentify: ' release ', enable: true, params: [],
          uploadType: 'http', uploadUrl: 'https://example.com/upload',
          objectKeyTemplate: '', downloadUrlTemplate: '{fileName}',
        },
      ],
    });
    const disk = JSON.parse(readFileSync(path.join(home, '.apkpub', 'apps', 'demo.json'), 'utf8'));
    expect(disk).toMatchObject({ channels: [{ name: 'huawei' }, { name: 'cdn', fileNameIdentify: 'release' }] });
    expect(disk).toEqual(await loadConfig('demo'));
  });

  it('默认导出清空认证头并保留普通请求头，显式导出密钥时保留原值', async () => {
    const ordinary = { 'Content-Type': 'application/octet-stream', 'X-Trace': 'trace', 'X-Author': 'dev' };
    const sensitive = {
      'X-Signature': 'DUMMY', 'X-Auth': 'DUMMY', 'X-Credential': 'DUMMY', 'X-Sign': 'DUMMY',
      'x_vendor_SIGNATURE': 'DUMMY', 'X-Api-Key': 'DUMMY', Authorization: 'DUMMY',
    };
    const headers = { ...ordinary, ...sensitive };
    await saveConfig({
      schemaVersion: 1, applicationId: 'demo', name: '示例', createTime: 1, enableChannel: true, extension: {},
      channels: [{
        type: 'custom', name: 'cdn', enable: true, params: [], headers,
        uploadType: 'http', uploadUrl: 'https://example.com/upload',
        objectKeyTemplate: '', downloadUrlTemplate: '{fileName}',
      }],
    });
    expect(JSON.parse(await exportConfig('demo')).channels[0].headers).toEqual({
      ...ordinary, ...Object.fromEntries(Object.keys(sensitive).map((key) => [key, ''])),
    });
    expect(JSON.parse(await exportConfig('demo', { includeSecrets: true })).channels[0].headers).toEqual(headers);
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
