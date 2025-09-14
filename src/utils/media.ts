import fs from 'fs';
import path from 'path';
import FormData from 'form-data';
import { httpRequest } from '../http';

export async function resolveMediaId(input?: number | string | null, verbose?: boolean): Promise<number | null> {
  if (input == null) return null;
  if (typeof input === 'number' && Number.isFinite(input)) return input;
  const filePath = String(input);
  const abs = path.isAbsolute(filePath) ? filePath : path.join(process.cwd(), filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Featured image file not found: ${abs}`);
  }
  const stat = fs.statSync(abs);
  if (!stat.isFile()) throw new Error(`Featured image path is not a file: ${abs}`);

  const form = new FormData();
  form.append('files', fs.createReadStream(abs));
  const headers = form.getHeaders();
  const { data } = await httpRequest<any[]>(
    {
      url: '/api/upload',
      method: 'POST',
      data: form,
      headers,
    }
  );
  if (!Array.isArray(data) || !data[0]?.id) {
    throw new Error('Upload failed: unexpected response');
  }
  const id = data[0].id as number;
  if (verbose) console.log(`Uploaded media '${filePath}' -> id ${id}`);
  return id;
}
