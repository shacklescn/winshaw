import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, LockKeyhole } from 'lucide-react';
import type { Session } from '../../shared/types';

export interface DesktopCommand { label: string; run: () => void; disabled?: boolean; shortcut?: string; checked?: boolean; }
export interface DesktopMenu { label: string; commands: DesktopCommand[]; }

export function DesktopChrome({ menus, sessions, onAddress, children }: { menus: DesktopMenu[]; sessions: Session[]; onAddress: (value: string) => void; children: ReactNode }) {
  const [open, setOpen] = useState<number | null>(null);
  const [address, setAddress] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const triggers = useRef<(HTMLButtonElement | null)[]>([]);
  const popup = useRef<HTMLDivElement>(null);
  const close = (restore = false) => { if (restore && open !== null) triggers.current[open]?.focus(); setOpen(null); };
  useEffect(() => {
    if (open === null) return;
    const outside = (event: MouseEvent) => { if (!root.current?.querySelector('.desktop-menubar')?.contains(event.target as Node)) setOpen(null); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);
  useEffect(() => { if (open !== null) popup.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, [open]);
  return <div className="desktop-chrome" ref={root} onKeyDown={event => {
    if (open === null) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
    if (event.key === 'Tab') close();
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); setOpen((open + (event.key === 'ArrowRight' ? 1 : menus.length - 1)) % menus.length); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const items = Array.from(popup.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || []);
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(current + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
  }}>
    <nav className="desktop-menubar" role="menubar" aria-label="应用菜单">{menus.map((menu, index) => <div className="desktop-menu" key={menu.label}>
      <button ref={node => { triggers.current[index] = node; }} role="menuitem" aria-haspopup="menu" aria-expanded={open === index} className={open === index ? 'open' : ''} onClick={() => setOpen(open === index ? null : index)} onMouseEnter={() => { if (open !== null) setOpen(index); }} onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); setOpen(index); } }}>{menu.label}</button>
      {open === index && <div ref={popup} className="desktop-menu-popup" role="menu" aria-label={`${menu.label}菜单`}>{menu.commands.map(command => <button role="menuitem" key={command.label} disabled={command.disabled} onClick={() => { close(true); command.run(); }}><span className="menu-check">{command.checked ? '✓' : ''}</span><span>{command.label}</span>{command.shortcut && <kbd>{command.shortcut}</kbd>}</button>)}</div>}
    </div>)}</nav>
    {children}
    <form className="quick-address" onSubmit={event => { event.preventDefault(); if (address.trim()) onAddress(address.trim()); }}>
      <LockKeyhole size={13}/><input aria-label="连接地址" list="quick-address-sessions" value={address} onChange={event => setAddress(event.target.value)} placeholder="主机、IP 地址或会话名称" autoCapitalize="none" autoComplete="off" spellCheck={false}/><datalist id="quick-address-sessions">{sessions.map(session => <option value={session.name} key={session.id}>{session.username}@{session.host}:{session.port}</option>)}</datalist><button type="submit" aria-label="打开连接地址" title="打开连接地址" disabled={!address.trim()}><ArrowRight size={14}/></button>
    </form>
  </div>;
}
