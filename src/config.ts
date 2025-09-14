import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { Config } from './types';

function loadEnv() {
  // Prefer .env.local if present; otherwise .env
  const cwd = process.cwd();
  const local = path.join(cwd, '.env.local');
  const env = path.join(cwd, '.env');
  if (fs.existsSync(local)) dotenv.config({ path: local });
  else if (fs.existsSync(env)) dotenv.config({ path: env });
  else dotenv.config();
}

export function getConfig(): Config {
  loadEnv();
  const baseURL = process.env.STRAPI_URL || process.env.STRAPI_BASE_URL;
  const token = process.env.STRAPI_API_TOKEN || process.env.STRAPI_TOKEN;
  if (!baseURL) throw new Error('Missing STRAPI_URL in env');
  if (!token) throw new Error('Missing STRAPI_API_TOKEN in env');
  return {
    baseURL,
    token,
    authorsUID: process.env.STRAPI_AUTHORS_UID || 'pages-authors',
    quotesUID: process.env.STRAPI_QUOTES_UID || 'quotes',
    timeoutMs: Number(process.env.HTTP_TIMEOUT_MS || 15000),
  };
}
