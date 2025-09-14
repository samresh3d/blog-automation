import axios, { AxiosRequestConfig } from 'axios';
import { getConfig } from './config';
import { requestWithRetry } from './utils/retry';

export async function httpRequest<T = any>(config: AxiosRequestConfig) {
  const cfg = getConfig();
  const merged: AxiosRequestConfig = {
    baseURL: cfg.baseURL,
    timeout: cfg.timeoutMs,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      ...(config.headers || {}),
    },
    ...config,
  };
  return requestWithRetry<T>(merged, { retries: 3 });
}
