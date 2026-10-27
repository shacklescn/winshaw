import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, ChevronDown, LockKeyhole, Menu } from 'lucide-react';
import type { Session } from '../../shared/types';

export interface DesktopCommand { label: string; run: () => void; disabled?: boolean; shortcut?: string; checked?: boolean; }
export interface DesktopMenu { label: string; commands: DesktopCommand[]; }

export function DesktopChrome({ menus, children }: { menus: DesktopMenu[]; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const triggers = useRef<(HTMLButtonElement | null)[]>([]);
  const popup = useRef<HTMLDivElement>(null);
  const close = (restore = false) => { setOpen(null); setExpanded(false); if (restore) toggle.current?.focus(); };
  useEffect(() => {
    if (!expanded) return;
    const outside = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) close(); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [expanded]);
  useEffect(() => { if (expanded && open === null) triggers.current[0]?.focus(); }, [expanded]);
  useEffect(() => { if (open !== null) popup.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, [open]);
  return <div className="desktop-chrome">
    <div className="application-menu" ref={root} onKeyDown={event => {
      if (!expanded) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (open !== null) { triggers.current[open]?.focus(); setOpen(null); } else close(true); }
      if (event.key === 'Tab') close();
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const current = open ?? triggers.current.indexOf(document.activeElement as HTMLButtonElement);
        const next = ((current < 0 ? 0 : current) + (event.key === 'ArrowRight' ? 1 : menus.length - 1)) % menus.length;
        if (open !== null) setOpen(next); else triggers.current[next]?.focus();
      }
      if (open !== null && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End')) {
        event.preventDefault();
        const items = Array.from(popup.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || []);
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        items[next]?.focus();
      }
    }}>
      <button ref={toggle} className={`application-menu-toggle ${expanded ? 'active' : ''}`} aria-label="应用菜单" aria-expanded={expanded} aria-controls="application-menubar" onClick={() => { if (expanded) close(true); else setExpanded(true); }} onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setExpanded(true); setOpen(0); } }}><Menu size={15}/><span>应用菜单</span><ChevronDown size={12}/></button>
      {expanded && <nav id="application-menubar" className="desktop-menubar" role="menubar" aria-label="应用菜单分组">{menus.map((menu, index) => <div className="desktop-menu" key={menu.label}>
        <button ref={node => { triggers.current[index] = node; }} role="menuitem" aria-haspopup="menu" aria-expanded={open === index} className={open === index ? 'open' : ''} onClick={() => setOpen(open === index ? null : index)} onMouseEnter={() => { if (open !== null) setOpen(index); }} onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); setOpen(index); } }}>{menu.label}</button>
        {open === index && <div ref={popup} className="desktop-menu-popup" role="menu" aria-label={`${menu.label}菜单`}>{menu.commands.map(command => <button role="menuitem" key={command.label} disabled={command.disabled} onClick={() => { close(true); command.run(); }}><span className="menu-check">{command.checked ? '✓' : ''}</span><span>{command.label}</span>{command.shortcut && <kbd>{command.shortcut}</kbd>}</button>)}</div>}
      </div>)}</nav>}
    </div>
    {children}
  </div>;
}

export function QuickAddress({ sessions, onAddress }: { sessions: Session[]; onAddress: (value: string) => void }) {
  const [address, setAddress] = useState('');
  return <form className="quick-address" onSubmit={event => { event.preventDefault(); if (address.trim()) onAddress(address.trim()); }}>
    <LockKeyhole size={13}/><input aria-label="连接地址" list="quick-address-sessions" value={address} onChange={event => setAddress(event.target.value)} placeholder="主机、IP 地址或会话名称" autoCapitalize="none" autoComplete="off" spellCheck={false}/><datalist id="quick-address-sessions">{sessions.map(session => <option value={session.name} key={session.id}>{session.username}@{session.host}:{session.port}</option>)}</datalist><button type="submit" aria-label="打开连接地址" title="打开连接地址" disabled={!address.trim()}><ArrowRight size={14}/></button>
  </form>;
}
