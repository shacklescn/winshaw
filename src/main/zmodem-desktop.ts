import { app, dialog, type BrowserWindow } from 'electron';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { ZmodemFiles } from './zmodem';

export function desktopZmodem(getWindow: () => BrowserWindow | null): ZmodemFiles {
  return {
    async upload(session, signal) {
      const window = getWindow();
      if (!window || signal.aborted) return [];
      const result = await dialog.showOpenDialog(window, {
        title: `rz · 上传到 ${session}`, buttonLabel: '上传', properties: ['openFile', 'multiSelections']
      });
      return result.canceled || signal.aborted ? [] : result.filePaths;
    },
    async download(session, name, size, signal) {
      const window = getWindow();
      if (!window || signal.aborted) return null;
      const result = await dialog.showSaveDialog(window, {
        title: `sz · 从 ${session} 下载`, message: `${session} · ${size.toLocaleString()} 字节`,
        defaultPath: path.join(app.getPath('downloads'), name), buttonLabel: '保存'
      });
      if (result.canceled || !result.filePath || signal.aborted) return null;
      const destination = result.filePath;
      const staging = await mkdtemp(path.join(path.dirname(destination), '.winshaw-sz-'));
      const temporary = path.join(staging, 'download');
      const discard = () => rm(staging, { recursive: true, force: true });
      return {
        stream: createWriteStream(temporary, { flags: 'wx', mode: 0o600 }),
        async commit() {
          await rename(temporary, destination);
          await discard();
        },
        discard,
      };
    }
  };
}
