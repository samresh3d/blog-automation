import fs from 'fs';
import path from 'path';
import { upsertArticleFromFile } from './upsertOne';
import { UpsertFlags } from '../types';

export async function upsertFromDir(dirPath: string, flags?: UpsertFlags) {
  const abs = path.isAbsolute(dirPath) ? dirPath : path.join(process.cwd(), dirPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new Error(`Directory not found: ${abs}`);
  }
  const files = fs.readdirSync(abs)
    .filter((f) => f.toLowerCase().endsWith('.json'))
    .map((f) => path.join(abs, f));
  const results = [] as any[];
  for (const file of files) {
    try {
      if (flags?.verbose) console.log(`Processing ${file}`);
      const res = await upsertArticleFromFile(file, flags);
      results.push(res);
      console.log(`${res.action} id=${res.id} slug=${res.slug} status=${res.status} publishedAt=${res.publishedAt}`);
      if (res.authorId) console.log(`  authorId=${res.authorId}`);
      if (res.featuredImageId) console.log(`  featuredImageId=${res.featuredImageId}`);
      if (res.quoteIds && res.quoteIds.length) console.log(`  quoteIds=[${res.quoteIds.join(',')}]`);
    } catch (e) {
      console.error(`Error for ${file}:`, (e as any)?.response?.data || (e as any)?.message || e);
      process.exitCode = 1;
    }
  }
  return results;
}
