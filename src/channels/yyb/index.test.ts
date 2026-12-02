import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import nock from 'nock';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { yybChannel, buildYybForm } from './index.js';
import type { UploadContext } from '../Channel.js';
import { ApkpubError, ErrorCode } from '../../errors/ApkpubError.js';

const HOST = 'https://p.open.qq.com';
const API = '/open_file/developer_api';
const COS_HOST = 'https://yyb-upload.cos.ap-guangzhou.myqcloud.com';
const config = { user_id: 'u1', access_secret: 'sk', app_id: '1001' };
const APK_CONTENT = Buffer.from('fake apk content');
const APK_MD5 = createHash('md5').update(APK_CONTENT).digest('hex');

let apkPath: string;

beforeAll(() => {
  apkPath = path.join(tmpdir(), `yyb-${randomUUID()}.apk`);
  writeFileSync(apkPath, APK_CONTENT);
});

afterAll(() => {
  rmSync(apkPath, { force: true });
});

afterEach(() => {
  nock.cleanAll();
});

function makeCtx(pkg: string, cfg: Record<string, unknown> = config): UploadContext {
  return {
    apkInfo: { filePath: apkPath, applicationId: pkg, versionCode: 100, versionName: '1.0.0', size: APK_CONTENT.length },
    filePath: apkPath,
    desc: '更新说明',
    config: cfg,
    onProgress: () => {},
    signal: new AbortController().signal,
  };
}

/** 校验表单签名：除 sign 外按 key 排序拼接后 HMAC-SHA256 */
function verifySign(form: URLSearchParams, secret: string): boolean {
  const entries = [...form.entries()].filter(([k]) => k !== 'sign').sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const expected = createHmac('sha256', secret)
    .update(entries.map(([k, v]) => `${k}=${v}`).join('&'))
    .digest('hex');
  return form.get('sign') === expected;
}

describe('buildYybForm', () => {
  it('附加 user_id 与秒级 timestamp，并按排序参数生成签名', () => {
    const form = buildYybForm({ pkg_name: 'com.test', app_id: '1' }, { user_id: 'u1', access_secret: 'sk' });
    expect(form.get('user_id')).toBe('u1');
    expect(form.get('timestamp')).toMatch(/^\d{10}$/);
    expect(verifySign(form, 'sk')).toBe(true);
  });

  it('空值参数不参与签名也不发送', () => {
    const form = buildYybForm({ pkg_name: 'com.test', feature: '' }, { user_id: 'u1', access_secret: 'sk' });
    expect(form.has('feature')).toBe(false);
    expect(verifySign(form, 'sk')).toBe(true);
  });
});

describe('yybChannel.getMarketState', () => {
  it('审核中时不允许提交', async () => {
    let body = '';
    nock(HOST)
      .post(`${API}/query_app_update_status`, (b) => {
        body = new URLSearchParams(b).toString();
        return true;
      })
      .reply(200, { ret: 0, msg: 'ok', audit_status: 1 });

    const state = await yybChannel.getMarketState!('com.test.app', config);
    expect(state).toEqual({
      reviewState: 'reviewing',
      enableSubmit: false,
      lastVersionCode: 0,
      lastVersionName: '',
      versionUnavailable: true,
    });
    const form = new URLSearchParams(body);
    expect(form.get('pkg_name')).toBe('com.test.app');
    expect(form.get('app_id')).toBe('1001');
    expect(verifySign(form, 'sk')).toBe(true);
  });

  it('审核通过视为已上架', async () => {
    nock(HOST).post(`${API}/query_app_update_status`).reply(200, { ret: 0, audit_status: 3 });
    const state = await yybChannel.getMarketState!('com.test.app', config);
    expect(state?.reviewState).toBe('online');
    expect(state?.enableSubmit).toBe(true);
  });

  it('业务码非 0 抛出 CHANNEL_STATE_FAILED', async () => {
    nock(HOST).post(`${API}/query_app_update_status`).reply(200, { ret: 1000009, msg: 'app_id与包名不匹配' });
    const err = await yybChannel.getMarketState!('com.test.app', config).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApkpubError);
    expect((err as ApkpubError).code).toBe(ErrorCode.CHANNEL_STATE_FAILED);
    expect((err as ApkpubError).message).toContain('1000009');
  });
});

describe('yybChannel.upload', () => {
  it('完整链路：获取上传信息 → PUT 到 COS → 提交更新', async () => {
    let updateBody = '';
    nock(HOST)
      .post(`${API}/get_file_upload_info`)
      .reply(200, { ret: 0, pre_sign_url: `${COS_HOST}/apk/abc?sign=x`, serial_number: 'sn-1' });
    const cos = nock(COS_HOST)
      .put('/apk/abc', (b) => b === APK_CONTENT.toString())
      .query({ sign: 'x' })
      .reply(200);
    nock(HOST)
      .post(`${API}/update_app`, (b) => {
        updateBody = new URLSearchParams(b).toString();
        return true;
      })
      .reply(200, { ret: 0, msg: 'ok' });

    const result = await yybChannel.upload(makeCtx('com.test.app'));
    expect(result.message).toContain('成功');
    expect(cos.isDone()).toBe(true);

    const form = new URLSearchParams(updateBody);
    expect(form.get('apk32_flag')).toBe('1');
    expect(form.get('apk32_file_serial_number')).toBe('sn-1');
    expect(form.get('apk32_file_md5')).toBe(APK_MD5);
    expect(form.has('apk64_flag')).toBe(false);
    expect(form.get('deploy_type')).toBe('1');
    expect(form.get('feature')).toBe('更新说明');
    expect(verifySign(form, 'sk')).toBe(true);
  });

  it('apk64_only=true 时按 64 位包提交', async () => {
    let updateBody = '';
    nock(HOST)
      .post(`${API}/get_file_upload_info`)
      .reply(200, { ret: 0, pre_sign_url: `${COS_HOST}/apk/abc`, serial_number: 'sn-64' });
    nock(COS_HOST).put('/apk/abc').reply(200);
    nock(HOST)
      .post(`${API}/update_app`, (b) => {
        updateBody = new URLSearchParams(b).toString();
        return true;
      })
      .reply(200, { ret: 0 });

    await yybChannel.upload(makeCtx('com.test.app', { ...config, apk64_only: 'true' }));
    const form = new URLSearchParams(updateBody);
    expect(form.get('apk32_flag')).toBe('2');
    expect(form.get('apk64_flag')).toBe('1');
    expect(form.get('apk64_file_serial_number')).toBe('sn-64');
    expect(form.get('apk64_file_md5')).toBe(APK_MD5);
    expect(form.has('apk32_file_serial_number')).toBe(false);
  });

  it('上传信息缺少 pre_sign_url 时抛错', async () => {
    nock(HOST).post(`${API}/get_file_upload_info`).reply(200, { ret: 0, serial_number: 'sn-1' });
    await expect(yybChannel.upload(makeCtx('com.test.app'))).rejects.toBeInstanceOf(ApkpubError);
  });

  it('预签名地址指向内网时拦截', async () => {
    nock(HOST)
      .post(`${API}/get_file_upload_info`)
      .reply(200, { ret: 0, pre_sign_url: 'http://127.0.0.1/apk', serial_number: 'sn-1' });
    const err = await yybChannel.upload(makeCtx('com.test.app')).catch((e: unknown) => e);
    expect((err as ApkpubError).code).toBe(ErrorCode.SSRF_BLOCKED);
  });

  it('COS 返回非 2xx 时抛错', async () => {
    nock(HOST)
      .post(`${API}/get_file_upload_info`)
      .reply(200, { ret: 0, pre_sign_url: `${COS_HOST}/apk/abc`, serial_number: 'sn-1' });
    nock(COS_HOST).put('/apk/abc').reply(403, 'SignatureDoesNotMatch');
    const err = await yybChannel.upload(makeCtx('com.test.app')).catch((e: unknown) => e);
    expect((err as ApkpubError).code).toBe(ErrorCode.CHANNEL_UPLOAD_FAILED);
    expect((err as ApkpubError).message).toContain('403');
  });

  it('提交更新业务码非 0 时抛错且不重试', async () => {
    nock(HOST)
      .post(`${API}/get_file_upload_info`)
      .reply(200, { ret: 0, pre_sign_url: `${COS_HOST}/apk/abc`, serial_number: 'sn-1' });
    nock(COS_HOST).put('/apk/abc').reply(200);
    const update = nock(HOST)
      .post(`${API}/update_app`)
      .reply(200, { ret: 4000045, msg: '解析校验32位或32&64位兼容包失败' });

    const err = await yybChannel.upload(makeCtx('com.test.app')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApkpubError);
    expect((err as ApkpubError).message).toContain('4000045');
    expect(update.isDone()).toBe(true);
  });

  it('缺少 app_id 时凭证校验失败', async () => {
    await expect(
      yybChannel.validateCredentials!({ user_id: 'u1', access_secret: 'sk' }),
    ).rejects.toThrow();
  });
});
