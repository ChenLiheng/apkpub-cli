import { describe, it, expect, vi } from 'vitest';
import { lookup } from 'node:dns/promises';
import { AxiosError } from 'axios';
import { assertSafeUrl, assertSafeUrlAsync, ensureJsonObject, isRetryableError, sleep, withRetry } from './http.js';
import { ApkpubError, ErrorCode } from '../errors/ApkpubError.js';

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(),
}));

function mockLookupAll(address: string): void {
  vi.mocked(lookup).mockResolvedValueOnce([{ address, family: 4 }] as never);
}

describe('assertSafeUrl', () => {
  it('无效地址报错不会回显签名', () => {
    expect(() => assertSafeUrl('invalid?signature=DUMMY')).toThrow(/^无效的 URL$/);
  });

  it('允许公网 https 地址', () => {
    expect(() => assertSafeUrl('https://example.com/upload')).not.toThrow();
  });

  it('默认拒绝 HTTP 明文协议', () => {
    try {
      assertSafeUrl('http://example.com/upload');
      expect.unreachable('应当抛出异常');
    } catch (err) {
      expect((err as ApkpubError).code).toBe(ErrorCode.SSRF_BLOCKED);
    }
  });

  it('允许显式启用 HTTP', () => {
    expect(() => assertSafeUrl('http://example.com/upload', 'URL', { allowHttp: true })).not.toThrow();
  });

  it('拒绝非法 URL', () => {
    try {
      assertSafeUrl('not-a-url');
      expect.unreachable('应当抛出异常');
    } catch (err) {
      expect((err as ApkpubError).code).toBe(ErrorCode.INVALID_ARGUMENT);
    }
  });

  it('拒绝非 http/https 协议', () => {
    try {
      assertSafeUrl('ftp://example.com/file');
      expect.unreachable('应当抛出异常');
    } catch (err) {
      expect((err as ApkpubError).code).toBe(ErrorCode.SSRF_BLOCKED);
    }
  });

  it.each([
    'http://localhost/x',
    'http://127.0.0.1/x',
    'http://10.0.0.1/x',
    'http://172.16.0.1/x',
    'http://192.168.1.1/x',
    'http://169.254.1.1/x',
    'http://[::1]/x',
    'http://[fc00::1]/x',
    'http://[fe80::1]/x',
    'http://2130706433/x',
    'http://[::ffff:127.0.0.1]/x',
    'http://[::ffff:7f00:1]/x',
    'http://[::ffff:a9fe:a9fe]/x',
    'http://[::ffff:10.0.0.1]/x',
    'http://[::127.0.0.1]/x',
    'http://[64:ff9b::a00:1]/x',
    'http://[::]/x',
    'http://[fd12::1]/x',
    'http://100.64.0.1/x',
    'http://0x7f.1/x',
    'http://224.0.0.1/x',
    'http://255.255.255.255/x',
    'http://foo.localhost/x',
  ])('拒绝内网地址 %s', (url) => {
    try {
      assertSafeUrl(url);
      expect.unreachable('应当抛出异常');
    } catch (err) {
      expect((err as ApkpubError).code).toBe(ErrorCode.SSRF_BLOCKED);
    }
  });

  it.each([
    'https://8.8.8.8/x',
    'https://[2001:4860:4860::8888]/x',
    'https://[::ffff:8.8.8.8]/x',
    'https://172.32.0.1/x',
  ])('允许公网地址 %s', (url) => {
    expect(() => assertSafeUrl(url)).not.toThrow();
  });

  it('拒绝 DNS 解析到 IPv4 映射的回环地址', async () => {
    vi.mocked(lookup).mockResolvedValueOnce([{ address: '::ffff:127.0.0.1', family: 6 }] as never);
    await expect(assertSafeUrlAsync('https://rebind.example.com/x')).rejects.toMatchObject({
      code: ErrorCode.SSRF_BLOCKED,
    });
  });
});

describe('assertSafeUrlAsync', () => {
  it('允许 DNS 解析到公网地址', async () => {
    mockLookupAll('93.184.216.34');
    await expect(assertSafeUrlAsync('https://example.com/upload')).resolves.toBeUndefined();
  });

  it('拒绝 DNS 解析到内网地址', async () => {
    mockLookupAll('10.0.0.2');
    await expect(assertSafeUrlAsync('https://internal.example.com/upload')).rejects.toMatchObject({
      code: ErrorCode.SSRF_BLOCKED,
    });
  });

  it('HTTP 兼容模式会输出安全警告到 stderr', async () => {
    mockLookupAll('93.184.216.34');
    const writeSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await assertSafeUrlAsync('http://user:DUMMY@example.com/upload?signature=DUMMY', '上传地址', {
        allowHttp: true, warnOnHttp: true,
      });
      expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining('HTTP 明文 URL'));
      expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining('http://example.com'));
      expect(writeSpy).not.toHaveBeenCalledWith(expect.stringContaining('DUMMY'));
    } finally {
      writeSpy.mockRestore();
    }
  });
});

describe('withRetry', () => {
  it('首次成功不重试', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    await expect(withRetry(fn, { retries: 3, delayMs: 0 })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('可重试错误会重试到成功', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new ApkpubError({ code: ErrorCode.NETWORK_ERROR, message: 'net' }))
      .mockResolvedValue('ok');
    await expect(withRetry(fn, { retries: 3, delayMs: 0 })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('不可重试错误立即抛出', async () => {
    const fn = vi
      .fn()
      .mockRejectedValue(new ApkpubError({ code: ErrorCode.INVALID_ARGUMENT, message: 'bad', retryable: false }));
    await expect(withRetry(fn, { retries: 3, delayMs: 0 })).rejects.toBeInstanceOf(ApkpubError);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('超过重试次数后抛出最后一次错误', async () => {
    const fn = vi.fn().mockRejectedValue(new ApkpubError({ code: ErrorCode.TIMEOUT, message: 'timeout' }));
    await expect(withRetry(fn, { retries: 2, delayMs: 0 })).rejects.toBeInstanceOf(ApkpubError);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('已取消的信号立即抛 TIMEOUT', async () => {
    const controller = new AbortController();
    controller.abort();
    const fn = vi.fn().mockResolvedValue('ok');
    await expect(withRetry(fn, { signal: controller.signal })).rejects.toBeInstanceOf(ApkpubError);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('sleep', () => {
  it('取消时立即以「操作已取消」拒绝', async () => {
    const controller = new AbortController();
    const pending = sleep(60_000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: ErrorCode.TIMEOUT, retryable: false });
  });

  it('信号已取消时直接拒绝', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(sleep(10, controller.signal)).rejects.toBeInstanceOf(ApkpubError);
  });

  it('正常结束后移除 abort 监听', async () => {
    const controller = new AbortController();
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');
    await sleep(1, controller.signal);
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

describe('withRetry 取消', () => {
  it('执行过程中被取消时不再重试', async () => {
    const controller = new AbortController();
    const fn = vi.fn().mockImplementation(async () => {
      controller.abort();
      throw new Error('network');
    });
    await expect(withRetry(fn, { retries: 3, delayMs: 0, signal: controller.signal })).rejects.toMatchObject({
      code: ErrorCode.TIMEOUT,
    });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('ensureJsonObject', () => {
  it('对象原样返回', () => {
    expect(ensureJsonObject({ a: 1 }, { channel: 'x', step: 's' })).toEqual({ a: 1 });
  });

  it.each([
    ['<html>502</html>', 502, true],
    [undefined, 200, false],
    [[], 200, false],
  ])('非对象响应 %j (HTTP %s) 抛错，retryable=%s', (data, status, retryable) => {
    try {
      ensureJsonObject(data, { channel: 'oppo', step: '获取token', status });
      expect.unreachable('应当抛出异常');
    } catch (err) {
      expect((err as ApkpubError).code).toBe(ErrorCode.CHANNEL_UPLOAD_FAILED);
      expect((err as ApkpubError).retryable).toBe(retryable);
      expect((err as ApkpubError).channel).toBe('oppo');
    }
  });
});

describe('isRetryableError', () => {
  it('ApkpubError 按 retryable 判断', () => {
    expect(isRetryableError(new ApkpubError({ code: ErrorCode.NETWORK_ERROR, message: 'net' }))).toBe(true);
    expect(
      isRetryableError(new ApkpubError({ code: ErrorCode.INVALID_ARGUMENT, message: 'bad', retryable: false })),
    ).toBe(false);
  });

  it('无响应的 axios 错误可重试，4xx 不重试，5xx / 429 重试', () => {
    expect(isRetryableError(new AxiosError('timeout', 'ECONNABORTED'))).toBe(true);
    const withStatus = (status: number) =>
      new AxiosError('http', 'ERR_BAD_RESPONSE', undefined, undefined, { status } as never);
    expect(isRetryableError(withStatus(400))).toBe(false);
    expect(isRetryableError(withStatus(429))).toBe(true);
    expect(isRetryableError(withStatus(503))).toBe(true);
  });

  it('系统网络错误码可重试，普通编程错误不重试', () => {
    expect(isRetryableError(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isRetryableError(new TypeError('x is undefined'))).toBe(false);
  });

  it('withRetry 遇到普通错误不重试', async () => {
    const fn = vi.fn().mockRejectedValue(new TypeError('bug'));
    await expect(withRetry(fn, { retries: 3, delayMs: 0 })).rejects.toBeInstanceOf(TypeError);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
