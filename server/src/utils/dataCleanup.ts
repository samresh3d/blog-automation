import { promises as fs } from "fs";
import { join, resolve } from "path";

const DATA_ROOT = resolve(__dirname, "..", "..", "..", "data");

const DIRECTORIES_TO_CLEAR = [
  join(DATA_ROOT, "agent-dumps"),
  join(DATA_ROOT, "progress"),
];

async function removeEntry(path: string): Promise<void> {
  try {
    await fs.rm(path, { recursive: true, force: true });
  } catch (error) {
    console.warn(`[DataCleanup] Failed to remove ${path}`, error);
  }
}

async function clearDirectory(dir: string): Promise<void> {
  try {
    const entries = await fs.readdir(dir);
    await Promise.all(
      entries.map(async (entry) => {
        if (entry.startsWith(".")) {
          return;
        }
        const fullPath = join(dir, entry);
        await removeEntry(fullPath);
      })
    );
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code !== "ENOENT") {
      console.warn(`[DataCleanup] Failed to read ${dir}`, error);
    }
  }
}

export async function resetRunData(): Promise<void> {
  await Promise.all(DIRECTORIES_TO_CLEAR.map((dir) => clearDirectory(dir)));
}
