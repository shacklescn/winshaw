import { useEffect, useRef, type ReactNode } from 'react';
import { X, LoaderCircle, Folder, FileText, Link, AlertCircle } from 'lucide-react';
import type { FileEntry } from '../../shared/types';

export function Button({ children, onClick, title, disabled, tone = '', className = '', type = 'button' }: { children: ReactNode; onClick?: () => void; title?: string; disabled?: boolean; tone?: string; className?: string; type?: 'button' | 'submit' }) {
  return <button type={type} className={`button ${tone} ${className}`} onClick={onClick} title={title} disabled={disabled}>{children}</button>;
}
export function IconButton({ children, label, onClick, disabled, active = false }: { children: ReactNode; label: string; onClick: () => void; disabled?: boolean; active?: boolean }) {
  return <button type="button" className={`icon-button ${active ? 'active' : ''}`} aria-label={label} title={label} onClick={onClick} disabled={disabled}>{children}</button>;
}
export function requestCloseDialog(): boolean {
  const dialogs = document.querySelectorAll('[role="dialog"]');
  const top = dialogs.item(dialogs.length - 1);
  if (!top) return false;
  top.dispatchEvent(new Event('winshaw:close-dialog'));
  return true;
}
export function Modal({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    (ref.current?.querySelector<HTMLElement>('input, select, textarea') || ref.current?.querySelector<HTMLElement>('button'))?.focus();
    const key = (event: KeyboardEvent) => {
      const modals = document.querySelectorAll('[role="dialog"]');
      if (modals.item(modals.length - 1) !== ref.current) return;
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); }
      if (event.key === 'Tab') {
        const nodes = Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]') ?? []);
        if (!nodes.length) return;
        if (event.shiftKey && document.activeElement === nodes[0]) { event.preventDefault(); nodes.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0]?.focus(); }
      }
    };
    const node = ref.current!;
    const requestClose = () => closeRef.current();
    node.addEventListener('winshaw:close-dialog', requestClose);
    document.addEventListener('keydown', key);
    return () => { node.removeEventListener('winshaw:close-dialog', requestClose); document.removeEventListener('keydown', key); previous?.focus(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={`modal ${wide ? 'wide' : ''}`}><header><h2>{title}</h2><IconButton label="关闭对话框" onClick={onClose}><X size={17}/></IconButton></header>{children}</div></div>;
}
export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) { return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }
export function ErrorMessage({ error }: { error: string }) { return error ? <div className="inline-error" role="alert"><AlertCircle size={15}/><span>{error}</span></div> : null; }
export function Spinner() { return <LoaderCircle size={16} className="spin"/>; }
export function FileIcon({ entry }: { entry: FileEntry }) { return entry.type === 'directory' ? <Folder size={16} className="folder-icon"/> : entry.type === 'symlink' ? <Link size={15} className="muted"/> : <FileText size={15} className="muted"/>; }
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
export const uid = () => crypto.randomUUID();
export function sizeText(value: number): string { if (!Number.isFinite(value) || value < 0) return '—'; if (value < 1024) return `${value} B`; if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`; if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`; return `${(value / 1024 ** 3).toFixed(1)} GB`; }
export function baseName(path: string) { return path.replace(/\/+$/, '').split('/').at(-1) || ''; }
export function joinPath(directory: string, name: string) { return `${directory.replace(/\/+$/, '')}/${name}`; }
export function parentPath(path: string) { return path.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/'; }
export function dateText(value: number) { return value ? new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '—'; }
export function validName(value: string) { return !!value.trim() && !['.', '..'].includes(value.trim()) && !value.includes('/') && !value.includes('\0'); }
export const statusLabels: Record<string, string> = { connecting: '连接中', authenticating: '认证中', ready: '已连接', disconnected: '已断开', failed: '失败', closing: '断开中', queued: '排队中', running: '传输中', paused: '已暂停', completed: '已完成', cancelled: '已取消', skipped: '已跳过' };
