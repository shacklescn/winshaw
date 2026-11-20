import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import '../sidebar-resize.css';

const DEFAULT_WIDTH = 240;
const MIN_WIDTH = 208;
const MAX_WIDTH = 480;
const MIN_WORKSPACE_WIDTH = 600;
const STORAGE_KEY = 'winshaw.sessionSidebarWidth';

function savedWidth() {
  try {
    const width = Number(localStorage.getItem(STORAGE_KEY));
    if (Number.isInteger(width) && width >= MIN_WIDTH && width <= MAX_WIDTH) return width;
  } catch { /* The divider also works without persistent renderer storage. */ }
  return DEFAULT_WIDTH;
}

export function SessionSidebarFrame({ open, children }: { open: boolean; children: ReactNode }) {
  const sidebar = useRef<HTMLElement>(null);
  const [preferredWidth, setPreferredWidth] = useState(savedWidth);
  const [maximum, setMaximum] = useState(MAX_WIDTH);
  const width = Math.min(preferredWidth, maximum);
  const drag = useRef<{ pointerId: number; x: number; width: number; prior: number } | null>(null);

  useLayoutEffect(() => {
    const pane = sidebar.current!;
    const main = pane.parentElement!.querySelector<HTMLElement>('.main-workspace')!;
    const measure = () => {
      // Their combined width excludes any docked AI panel, but includes space under overlays.
      const available = pane.offsetWidth + main.offsetWidth;
      setMaximum(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, available - MIN_WORKSPACE_WIDTH)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    return () => observer.disconnect();
  }, []);

  const clamp = (value: number) => Math.max(MIN_WIDTH, Math.min(maximum, Math.round(value)));
  const save = (value: number) => {
    setPreferredWidth(value);
    try { localStorage.setItem(STORAGE_KEY, String(value)); } catch { /* Keep the in-memory width. */ }
  };
  const beginDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    handle.dataset.dragging = 'true';
    drag.current = { pointerId: event.pointerId, x: event.clientX, width, prior: preferredWidth };
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (start?.pointerId === event.pointerId) setPreferredWidth(clamp(start.width + event.clientX - start.x));
  };
  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (start?.pointerId !== event.pointerId) return;
    drag.current = null;
    delete event.currentTarget.dataset.dragging;
    if (event.type === 'pointerup' && event.clientX !== start.x) save(clamp(start.width + event.clientX - start.x));
    else setPreferredWidth(start.prior);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const resizeWithKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let next;
    switch (event.key) {
      case 'ArrowLeft': next = width - 16; break;
      case 'ArrowRight': next = width + 16; break;
      case 'Home': next = MIN_WIDTH; break;
      case 'End': next = maximum; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    save(clamp(next));
  };

  return <aside ref={sidebar} id="session-sidebar" className="sidebar resizable-sidebar"
    style={{ width, flexBasis: width, display: open ? undefined : 'none' }}>
    {children}
    <div className="sidebar-resizer" role="separator" aria-label="调整会话管理器宽度" aria-orientation="vertical"
      aria-controls="session-sidebar" aria-valuemin={MIN_WIDTH} aria-valuemax={maximum} aria-valuenow={width}
      aria-valuetext={`${width} 像素`} title="拖动调整会话管理器宽度" tabIndex={0}
      onPointerDown={beginDrag} onPointerMove={moveDrag} onPointerUp={finishDrag}
      onPointerCancel={finishDrag} onLostPointerCapture={finishDrag} onKeyDown={resizeWithKey}/>
  </aside>;
}
