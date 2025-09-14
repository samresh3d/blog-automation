import axios, { AxiosError, AxiosRequestConfig, AxiosResponse } from 'axios';

export interface RetryOptions {
  retries?: number;
  minDelayMs?: number; // base delay for backoff
  maxDelayMs?: number;
  factor?: number; // backoff factor
  retryMethods?: Array<string>; // uppercase methods to retry on 5xx
}

const defaultRetry: Required<RetryOptions> = {
  retries: 3,
  minDelayMs: 300,
  maxDelayMs: 3000,
  factor: 2,
  retryMethods: ['GET', 'PUT', 'DELETE', 'PATCH'],
};

function sleep(ms: number) {
  return new Promise((res) => setTimeout(res, ms));
}

export async function requestWithRetry<T = any>(
  config: AxiosRequestConfig,
  opts?: RetryOptions
): Promise<AxiosResponse<T>> {
  const options = { ...defaultRetry, ...(opts || {}) };
  let attempt = 0;
  let lastErr: unknown = null;
  while (attempt <= options.retries) {
    try {
      return await axios.request<T>(config);
    } catch (err) {
      lastErr = err;
      const axErr = err as AxiosError<any>;
      const status = axErr.response?.status;
      const method = (config.method || 'GET').toUpperCase();

      // Retry on 429 always
      const shouldRetry429 = status === 429;
      // Retry on 5xx for idempotent methods
      const is5xx = !!status && status >= 500 && status < 600;
      const shouldRetry5xx = is5xx && options.retryMethods.includes(method);
      // Retry on network errors / timeouts
      const isNetworkErr = !!axErr.code && ['ECONNABORTED', 'ETIMEDOUT', 'ENETRESET', 'ENETUNREACH', 'ECONNRESET', 'EAI_AGAIN'].includes(axErr.code);

      const shouldRetry = shouldRetry429 || shouldRetry5xx || isNetworkErr;

      if (!shouldRetry || attempt === options.retries) {
        throw err;
      }
      const delay = Math.min(options.maxDelayMs, options.minDelayMs * Math.pow(options.factor, attempt));
      await sleep(delay);
      attempt += 1;
    }
  }
  throw lastErr;
}

