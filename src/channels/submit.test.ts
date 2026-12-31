import nock from 'nock';
import { createHttpClient } from '../utils/http.js';
import { afterEach, expect, it } from 'vitest';
import { submitOnce } from './submit.js';

afterEach(() => { nock.cleanAll(); });

function submitResponse(channel: string, response: { status: number; data: unknown }, codePath: string) {
  return submitOnce(channel, createHttpClient(), {
    adapter: async (config) => ({ ...response, config, headers: {}, statusText: '' }),
  }, codePath);
}

it.each([
  { status: 502, data: { code: 0 } },
  { status: 408, data: {} },
  { status: 200, data: '<html>' },
  { status: 200, data: {} },
  { status: 403, data: { code: 0 } },
])('提交响应无法确认时禁止重试 %o', async (response) => {
  await expect(submitResponse('test', response, 'code')).rejects.toMatchObject({
    code: 'SUBMIT_RESULT_UNKNOWN', retryable: false,
  });
});

it('明确业务拒绝交给原有渠道校验逻辑处理', async () => {
  const response = { status: 200, data: { ret: { code: 17 } } };
  await expect(submitResponse('test', response, 'ret.code')).resolves.toMatchObject(response);
});

it.each(['0', 'invalid', ' ', 1.5, Infinity, NaN, true])('不将异常业务码 %j 判为明确拒绝', async (code) => {
  const request = { status: 200, data: { code } };
  await expect(submitResponse('honor', request, 'code')).rejects.toMatchObject({
    code: 'SUBMIT_RESULT_UNKNOWN', retryable: false,
  });
});

it('应用宝兼容数字字符串，VIVO 缺少明确子码时保守处理', async () => {
  const response = { status: 200, data: { ret: '0' } };
  await expect(submitResponse('yyb', response, 'ret')).resolves.toMatchObject(response);
  await expect(submitResponse('vivo', { status: 200, data: { code: 0 } }, 'code'))
    .rejects.toMatchObject({ code: 'SUBMIT_RESULT_UNKNOWN' });
});

it('同一客户端的普通查询仍跟随安全重定向', async () => {
  const origin = 'https://query.example.com';
  const client = createHttpClient();
  nock(origin).get('/submit').reply(308, '', { Location: origin + '/unexpected' });
  const unexpected = nock(origin).get('/unexpected').reply(200);
  nock(origin).get('/query').reply(307, '', { Location: origin + '/result' });
  nock(origin).get('/result').reply(200, { ok: true });
  await expect(submitOnce('test', client, { method: 'GET', url: origin + '/submit', maxRedirects: 5 }))
    .rejects.toMatchObject({ code: 'SUBMIT_RESULT_UNKNOWN' });
  expect(unexpected.isDone()).toBe(false);
  expect((await client.get(origin + '/query')).data).toEqual({ ok: true });
});
