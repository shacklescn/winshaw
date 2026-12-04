import { uid } from './uid';
import type { FileEntry, FileLocation } from '../shared/types';

export const FILE_DRAG_MIME = 'application/x-winshaw-file-drag';
export type FileDragSide = 'local' | 'remote';
export interface FileDragSnapshot { key: string; location: FileLocation; host: string; entries: FileEntry[] }
export type FileDragPanes = Record<FileDragSide, FileDragSnapshot | undefined>;
const opposite = (side: FileDragSide): FileDragSide => side === 'local' ? 'remote' : 'local';
const samePane = (a: FileDragSnapshot | undefined, b: FileDragSnapshot) => a?.key === b.key && a.location.side === b.location.side && a.location.path === b.location.path && a.location.connectionId === b.location.connectionId;
function freezeSnapshot(source: FileDragSnapshot): FileDragSnapshot {
  return Object.freeze({ ...source, location: Object.freeze({ ...source.location }), entries: Object.freeze(source.entries.map(entry => Object.freeze({ ...entry }))) }) as FileDragSnapshot;
}

/** Paths stay in this window's memory. DataTransfer carries only an unguessable, one-use token. */
export class FileDragRegistry {
  private active?: { token: string; source: FileDragSnapshot; destination: FileDragSnapshot };

  begin(source: FileDragSnapshot, panes: FileDragPanes): string | undefined {
    this.clear();
    const destination = panes[opposite(source.location.side)];
    if (!source.entries.length || !samePane(panes[source.location.side], source) || !destination) return;
    const token = uid();
    this.active = { token, source: freezeSnapshot(source), destination: freezeSnapshot(destination) };
    return token;
  }

  preview(panes: FileDragPanes, destination: FileDragSide): FileDragSnapshot | undefined {
    const active = this.active;
    if (!active || opposite(active.source.location.side) !== destination || !samePane(panes[active.source.location.side], active.source) || !samePane(panes[destination], active.destination)) return;
    return active.source;
  }

  take(token: string, panes: FileDragPanes, destination: FileDragSide): FileDragSnapshot | undefined {
    const source = token === this.active?.token ? this.preview(panes, destination) : undefined;
    this.clear();
    return source;
  }

  invalidate(panes: FileDragPanes): void {
    if (this.active && !this.preview(panes, opposite(this.active.source.location.side))) this.clear();
  }

  clear(): void { this.active = undefined; }
}
