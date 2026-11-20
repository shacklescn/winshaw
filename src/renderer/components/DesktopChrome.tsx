import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRight, LockKeyhole } from 'lucide-react';
import type { Session } from '../../shared/types';

export interface DesktopCommand { label: string; run: () => void; disabled?: boolean; shortcut?: string; checked?: boolean; }
export interface DesktopMenu { label: string; commands: DesktopCommand[]; }

export function DesktopChrome({ menus, children }: { menus: DesktopMenu[]; children: ReactNode }) {
  const [open, setOpen] = useState<number | null>(null);
  const [tabStop, setTabStop] = useState(0);
  const root = useRef<HTMLElement>(null);
  const triggers = useRef<(HTMLButtonElement | null)[]>([]);
  const popup = useRef<HTMLDivElement>(null);
  const startAtEnd = useRef(false);
  const openedByHover = useRef(false);

  const enabledItems = () => Array.from(popup.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []);
  const openGroup = (index: number, last = false) => {
    openedByHover.current = false;
    startAtEnd.current = last;
    setTabStop(index);
    setOpen(index);
  };
  const close = () => {
    if (open !== null) triggers.current[open]?.focus();
    setOpen(null);
  };
  useLayoutEffect(() => {
    if (open === null) return;
    const items = enabledItems();
    (items.at(startAtEnd.current ? -1 : 0) ?? triggers.current[open])?.focus();
  }, [open]);
  useEffect(() => {
    if (open === null) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(null);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);

  const handleKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key;
    const current = open ?? tabStop;
    if (key === 'Tab') {
      if (open !== null) close();
      return;
    }
    if (key === 'Escape' && open !== null) {
      close();
    } else if (key === 'ArrowLeft' || key === 'ArrowRight' || (open === null && (key === 'Home' || key === 'End'))) {
      let next = (current + (key === 'ArrowLeft' ? -1 : 1) + menus.length) % menus.length;
      if (key === 'Home') next = 0;
      if (key === 'End') next = menus.length - 1;
      if (open === null) triggers.current[next]?.focus();
      else openGroup(next);
    } else if (key === 'ArrowDown' || key === 'ArrowUp' || (open !== null && (key === 'Home' || key === 'End'))) {
      if (open === null) {
        openGroup(current, key === 'ArrowUp');
      } else {
        const items = enabledItems();
        if (items.length) {
          const selected = items.indexOf(document.activeElement as HTMLButtonElement);
          let next = (selected + (key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
          if (key === 'Home') next = 0;
          if (key === 'End') next = items.length - 1;
          items[next]?.focus();
        }
      }
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  return <div className="desktop-chrome">
    <nav ref={root} className="desktop-menubar" role="menubar" aria-label="应用菜单分组" onKeyDown={handleKeys}
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(null); }}>
      {menus.map((menu, index) => <div className="desktop-menu" role="none" key={menu.label}>
        <button type="button" ref={node => { triggers.current[index] = node; }} role="menuitem" aria-haspopup="menu"
          tabIndex={tabStop === index ? 0 : -1} aria-expanded={open === index}
          aria-controls={open === index ? `app-menu-${index}` : undefined} onFocus={() => setTabStop(index)}
          onClick={() => {
            if (open !== index) openGroup(index);
            else if (openedByHover.current) {
              openedByHover.current = false;
              enabledItems()[0]?.focus();
            } else close();
          }}
          onPointerEnter={event => {
            if (event.pointerType === 'mouse' && open !== null && open !== index) {
              openGroup(index);
              openedByHover.current = true;
            }
          }}>
          {menu.label}
        </button>
        {open === index && <div id={`app-menu-${index}`} ref={popup} className="desktop-menu-popup" role="menu" aria-label={`${menu.label}菜单`}>
          {menu.commands.map(command => <button type="button" role="menuitem" key={command.label} tabIndex={-1}
            disabled={command.disabled} onClick={() => { close(); command.run(); }}>
            <span className="menu-check" aria-hidden="true">{command.checked ? '✓' : ''}</span>
            <span>{command.label}</span>{command.shortcut && <kbd>{command.shortcut}</kbd>}
          </button>)}
        </div>}
      </div>)}
    </nav>
    <span className="toolbar-separator" aria-hidden="true"/>
    {children}
  </div>;
}

export function QuickAddress({ sessions, onAddress }: { sessions: Session[]; onAddress: (value: string) => void }) {
  const [address, setAddress] = useState('');
  return <form className="quick-address" onSubmit={event => { event.preventDefault(); if (address.trim()) onAddress(address.trim()); }}>
    <LockKeyhole size={13}/><input aria-label="连接地址" list="quick-address-sessions" value={address} onChange={event => setAddress(event.target.value)} placeholder="主机、IP 地址或会话名称" autoCapitalize="none" autoComplete="off" spellCheck={false}/><datalist id="quick-address-sessions">{sessions.map(session => <option value={session.name} key={session.id}>{session.username}@{session.host}:{session.port}</option>)}</datalist><button type="submit" aria-label="打开连接地址" title="打开连接地址" disabled={!address.trim()}><ArrowRight size={14}/></button>
  </form>;
}
