import type { AxiosInstance, AxiosRequestConfig, AxiosResponse } from 'axios';
import { ApkpubError, ErrorCode } from '../errors/ApkpubError.js';

export function unknownSubmission(channel: string, cause?: unknown): ApkpubError {
  return new ApkpubError({
    code: ErrorCode.SUBMIT_RESULT_UNKNOWN, channel, step: 'submit', retryable: false, cause,
    message: '无法确认提交结果，请先核对渠道后台，勿直接重试',
  });
}

/** 仅包裹最终非幂等请求。业务拒绝由各渠道原有逻辑处理，响应丢失时禁止重放 */
export async function submitOnce(
  channel: string,
  client: AxiosInstance,
  config: AxiosRequestConfig,
  codePath?: string,
): Promise<AxiosResponse<unknown>> {
  // 请求必须由此处发起，避免 Axios 在返回响应前自动重放 307/308
  const response = await client.request<unknown>({ ...config, maxRedirects: 0 })
    .catch((err: unknown) => { throw unknownSubmission(channel, err); });
  const { status, data } = response;
  if (status >= 500 || status === 408 || (status >= 300 && status < 400)) throw unknownSubmission(channel);
  if (codePath) {
    let code = data;
    for (const key of codePath.split('.')) {
      if (!code || typeof code !== 'object') throw unknownSubmission(channel);
      code = (code as Record<string, unknown>)[key];
    }
    // 只接受与市场校验逻辑一致的整数。应用宝原接口允许十进制字符串。
    if (channel === 'yyb' && typeof code === 'string' && /^-?\d+$/.test(code)) code = Number(code);
    if (!Number.isSafeInteger(code) || (status >= 400 && code === 0)) throw unknownSubmission(channel);
    if (channel === 'vivo' && code === 0) {
      const subCode = (data as Record<string, unknown>).subCode;
      const value = typeof subCode === 'string' && /^-?\d+$/.test(subCode) ? Number(subCode) : subCode;
      if (!Number.isSafeInteger(value)) throw unknownSubmission(channel);
    }
  }
  return response;
}
