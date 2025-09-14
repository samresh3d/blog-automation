#!/usr/bin/env node
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { upsertArticleFromFile, upsertArticleFromObject } from './cli/upsertOne';
import { upsertFromDir } from './cli/upsertDir';
import { getConfig } from './config';
import { httpRequest } from './http';
import fs from 'fs';

// Defer env validation until executing a command

async function deleteBySlug(slug: string, verbose?: boolean) {
  const { data } = await httpRequest<any>({
    url: '/api/pages-articles',
    method: 'GET',
    params: {
      'filters[slug][$eq]': slug,
      fields: 'id,slug',
      pagination: { pageSize: 1 },
    },
  });
  const item = data?.data?.[0];
  if (!item) {
    console.log(`No article with slug='${slug}'`);
    return;
  }
  const id = item.id;
  if (verbose) console.log(`Deleting id=${id} slug=${slug}`);
  await httpRequest<any>({ url: `/api/pages-articles/${id}`, method: 'DELETE' });
  console.log(`DELETED id=${id} slug=${slug}`);
}

// (no-op)

const argv = yargs(hideBin(process.argv))
  .scriptName('strapi-upsert')
  .usage('$0 [options]')
  .option('file', { type: 'string', describe: 'Path to JSON file' })
  .option('dir', { type: 'string', describe: 'Directory containing JSON files' })
  .option('publish', { type: 'boolean', default: false, describe: 'Force publish regardless of input' })
  .option('dryRun', { type: 'boolean', default: false, describe: 'Dry run: no writes, print payloads' })
  .option('verbose', { type: 'boolean', default: false })
  .option('preview', { type: 'boolean', default: false, describe: 'Preview populate=* after upsert' })
  .option('allowAuthorCreate', { type: 'boolean', default: true, describe: 'Create author if not found' })
  .option('deleteBySlug', { type: 'string', describe: 'Delete an article by slug and exit' })
  .check((args: any) => {
    if (!args.deleteBySlug && !args.file && !args.dir) {
      throw new Error('Provide --file or --dir (or --deleteBySlug)');
    }
    return true;
  })
  .help()
  .parseSync();

async function main() {
  const { file, dir, publish, dryRun, verbose, preview, allowAuthorCreate, deleteBySlug: delSlug } = argv as any;
  if (delSlug) {
    await deleteBySlug(delSlug, verbose);
    return;
  }
  const flags = { publish, dryRun, verbose, preview, allowAuthorCreate };
  if (file) {
    const res = await upsertArticleFromFile(file, flags);
    console.log(`${res.action} id=${res.id} slug=${res.slug} status=${res.status} publishedAt=${res.publishedAt}`);
    if (res.authorId) console.log(`  authorId=${res.authorId}`);
    if (res.featuredImageId) console.log(`  featuredImageId=${res.featuredImageId}`);
    if (res.quoteIds && res.quoteIds.length) console.log(`  quoteIds=[${res.quoteIds.join(',')}]`);
  }
  if (dir) {
    await upsertFromDir(dir, flags);
  }
}

main().catch((e) => {
  const data = (e as any)?.response?.data;
  if (data) {
    console.error('HTTP Error:', JSON.stringify(data, null, 2));
  } else {
    console.error('Error:', (e as any).message || e);
  }
  process.exit(1);
});

export { upsertArticleFromObject };
