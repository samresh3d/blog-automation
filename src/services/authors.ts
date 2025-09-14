import { httpRequest } from '../http';
import { Config } from '../types';
import { slugify } from '../utils/slug';

async function getAuthorByName(name: string, uid: string) {
  const { data } = await httpRequest<any>({
    url: `/api/${uid}`,
    method: 'GET',
    params: {
      'filters[name][$eq]': name,
      fields: 'id,name',
      pagination: { pageSize: 1 },
    },
  });
  const items = data?.data || [];
  return items[0]?.id || null;
}

async function getAuthorBySlug(slug: string, uid: string) {
  const { data } = await httpRequest<any>({
    url: `/api/${uid}`,
    method: 'GET',
    params: {
      'filters[slug][$eq]': slug,
      fields: 'id,slug',
      pagination: { pageSize: 1 },
    },
  });
  const items = data?.data || [];
  return items[0]?.id || null;
}

async function createAuthor(name: string, uid: string) {
  const payload = { data: { name, slug: slugify(name) } };
  const { data } = await httpRequest<any>({
    url: `/api/${uid}`,
    method: 'POST',
    data: payload,
    headers: { 'Content-Type': 'application/json' },
  });
  return data?.data?.id as number;
}

export async function resolveAuthorId(
  cfg: Config,
  value: string,
  opts?: { allowCreate?: boolean; verbose?: boolean; connectBy?: 'name' | 'slug' }
): Promise<number | null> {
  const uidCandidates = [cfg.authorsUID, 'authors'];
  let lastErr: unknown = null;
  for (const uid of uidCandidates) {
    try {
      const found = opts?.connectBy === 'slug'
        ? await getAuthorBySlug(value, uid)
        : await getAuthorByName(value, uid);
      if (found) return found;
      if (opts?.allowCreate) {
        const name = opts?.connectBy === 'slug' ? value.replace(/-/g, ' ') : value;
        const id = await createAuthor(name, uid);
        if (opts?.verbose) console.log(`Created author '${name}' -> ${id}`);
        return id;
      }
      return null;
    } catch (err) {
      lastErr = err;
      // try next candidate
      continue;
    }
  }
  throw lastErr as Error;
}
