/** The installed app's library: files in the app's own data folder. */
import { convertFileSrc } from "@tauri-apps/api/core";
import { appDataDir } from "@tauri-apps/api/path";
import { BaseDirectory, exists, mkdir, readDir, readFile, remove, rename, writeFile } from "@tauri-apps/plugin-fs";
import type { Store } from "./store";

const base = { baseDir: BaseDirectory.AppData };

export class TauriStore implements Store {
  private root?: Promise<string>;
  private made = new Set<string>();

  private async folderFor(path: string) {
    const parent = path.split("/").slice(0, -1).join("/");
    if (!parent || this.made.has(parent)) return;
    await mkdir(parent, { ...base, recursive: true });
    this.made.add(parent);
  }

  async read(path: string) {
    try {
      return await readFile(path, base);
    } catch {
      return null;
    }
  }

  async write(path: string, data: Uint8Array) {
    await this.folderFor(path);
    // Write beside the file and rename, so a crash never leaves half a file.
    const temporary = `${path}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(temporary, data, base);
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporary, path, { oldPathBaseDir: BaseDirectory.AppData, newPathBaseDir: BaseDirectory.AppData });
        return;
      } catch (error) {
        // Windows refuses while a scanner or indexer has the file open.
        if (attempt === 5) {
          await remove(temporary, base).catch(() => undefined);
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
  }

  async remove(path: string) {
    // A folder that goes has to be made again before the next write.
    for (const folder of this.made) if (folder === path || folder.startsWith(`${path}/`)) this.made.delete(folder);
    if (await exists(path, base)) await remove(path, { ...base, recursive: true });
  }

  async list(folder: string) {
    try {
      return (await readDir(folder, base)).map((entry) => entry.name);
    } catch {
      return [];
    }
  }

  async exists(path: string) {
    return exists(path, base);
  }

  async url(path: string) {
    const root = await (this.root ??= appDataDir());
    const separator = root.includes("\\") ? "\\" : "/";
    return convertFileSrc(root.replace(/[\\/]+$/, "") + separator + path.split("/").join(separator));
  }
}
