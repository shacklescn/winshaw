import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export interface TabMenuItem {
  label: string;
  icon: ReactNode;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
  separatorBefore?: boolean;
}

export function TabContextMenu({ x, y, caption, items, onClose }: { x: number; y: number; caption: string; items: TabMenuItem[]; onClose: (restoreFocus: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const [position, setPosition] = useState({ x, y });
  useLayoutEffect(() => {
    const box = ref.current!.getBoundingClientRect();
    setPosition({
      x: Math.max(6, Math.min(x, innerWidth - box.width - 6)),
      y: Math.max(6, Math.min(y, innerHeight - box.height - 6)),
    });
    ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [x, y]);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) closeRef.current(false); };
    const close = () => closeRef.current(false);
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, []);
  return <div ref={ref} className="sidebar-context-menu tab-context-menu" role="menu" aria-label="标签操作" style={{ left: position.x, top: position.y }} onContextMenu={event => event.preventDefault()} onKeyDown={event => {
    if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); onClose(true); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }}>
    <div className="sidebar-context-caption" title={caption}>{caption}</div>
    {items.map(item => <Fragment key={item.label}>
      {item.separatorBefore && <div className="context-menu-separator" role="separator"/>}
      <button type="button" role="menuitem" className={item.danger ? 'danger' : ''} disabled={item.disabled} onClick={() => { onClose(false); item.run(); }}>{item.icon}<span>{item.label}</span></button>
    </Fragment>)}
  </div>;
}
