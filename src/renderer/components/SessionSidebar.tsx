import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, CircleHelp, Clock3, Download, Folder, FolderInput, FolderPlus, LayoutGrid, MoreHorizontal, Pencil, Plus, Search, Server, ShieldCheck, Star, Trash2, Upload, X } from 'lucide-react';
import type { AppState, ConnectionInfo, Session, WinshawAPI } from '../../shared/types';
import { Button, ErrorMessage, Field, IconButton, Modal, Spinner, errorText } from './ui';
import { SystemIcon } from './SystemIcon';
import { SessionSidebarFrame } from './SessionSidebarFrame';
import '../sidebar-groups.css';

interface Props {
  open: boolean; state: AppState; connections: ConnectionInfo[]; activeSessionId?: string; searchRef: RefObject<HTMLInputElement | null>; api: WinshawAPI;
  onState: (state: AppState) => void; onClose: () => void; onNewSession: (group?: string) => void;
  onConnect: (session: Session) => void; onManage: (session: Session) => void; onFavorite: (session: Session) => void;
  onImport: () => void; onExport: () => void; onKnownHosts: () => void; onAbout: () => void;
}
type MenuTarget = { x: number; y: number; group?: string };
type GroupAction = { kind: 'create' } | { kind: 'rename' | 'delete'; name: string };
type MenuItem = { label: string; icon: ReactNode; run: () => void; disabled?: boolean; danger?: boolean };

function SidebarMenu({ target, items, onClose }: { target: MenuTarget; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const [position, setPosition] = useState({ x: target.x, y: target.y });
  useLayoutEffect(() => {
    const box = ref.current!.getBoundingClientRect();
    setPosition({ x: Math.max(6, Math.min(target.x, innerWidth - box.width - 6)), y: Math.max(6, Math.min(target.y, innerHeight - box.height - 6)) });
    ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [target]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const outside = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) closeRef.current(); };
    const close = () => closeRef.current();
    document.addEventListener('pointerdown', outside); window.addEventListener('resize', close);
    return () => { document.removeEventListener('pointerdown', outside); window.removeEventListener('resize', close); if (previous?.isConnected && document.activeElement === document.body) previous.focus(); };
  }, []);
  return <div ref={ref} className="sidebar-context-menu" role="menu" aria-label="会话管理" style={{ left: position.x, top: position.y }} onContextMenu={event => event.preventDefault()} onKeyDown={event => {
    if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); onClose(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }}>{target.group !== undefined && <div className="sidebar-context-caption">{target.group || '未分组'}</div>}{items.map(item => <button type="button" role="menuitem" className={item.danger ? 'danger' : ''} key={item.label} disabled={item.disabled} onClick={() => { onClose(); item.run(); }}>{item.icon}<span>{item.label}</span></button>)}</div>;
}

function GroupDialog({ action, count, api, onSaved, onClose }: { action: GroupAction; count: number; api: WinshawAPI; onSaved: (state: AppState, name?: string) => void; onClose: () => void }) {
  const [name, setName] = useState(action.kind === 'rename' ? action.name : '');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const title = action.kind === 'create' ? '新建分组' : action.kind === 'rename' ? '重命名分组' : '删除分组？';
  const save = async () => {
    if (busy) return;
    if (action.kind !== 'delete' && !name.trim()) { setError('请输入分组名称。'); return; }
    setBusy(true); setError('');
    try {
      const state = action.kind === 'create' ? await api.createGroup(name) : action.kind === 'rename' ? await api.renameGroup(action.name, name) : await api.deleteGroup(action.name);
      onSaved(state, action.kind === 'delete' ? undefined : name.trim()); onClose();
    } catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
  };
  return <Modal title={title} onClose={() => { if (!busy) onClose(); }}><form onSubmit={event => { event.preventDefault(); void save(); }}><div className="modal-body">
    {action.kind === 'delete' ? <><p>删除会话分组「{action.name}」？</p><p className="muted">{count ? `${count} 个会话将移到“未分组”，配置和保存的凭据都会保留。` : '该分组为空。'}正在打开的连接不受影响。</p></> : <><Field label="分组名称"><input value={name} maxLength={120} onChange={event => setName(event.target.value)} placeholder="例如：生产环境" autoComplete="off"/></Field><p className="muted small">分组是本机会话目录，可先创建空目录，再添加 SSH 会话。</p></>}
    <ErrorMessage error={error}/>
  </div><footer className="modal-footer"><Button onClick={onClose} disabled={busy}>取消</Button><Button type="submit" tone={action.kind === 'delete' ? 'danger' : 'primary'} disabled={busy}>{busy && <Spinner/>}{action.kind === 'create' ? '创建分组' : action.kind === 'rename' ? '保存名称' : '删除分组'}</Button></footer></form></Modal>;
}

export function SessionSidebar({ open, state, connections, activeSessionId, searchRef, api, onState, onClose, onNewSession, onConnect, onManage, onFavorite, onImport, onExport, onKnownHosts, onAbout }: Props) {
  const [query, setQuery] = useState(''); const [filter, setFilter] = useState<'all' | 'favorite' | 'recent'>('all');
  const [rootExpanded, setRootExpanded] = useState(true);
  const [collapsed, setCollapsed] = useState<string[]>([]); const [menu, setMenu] = useState<MenuTarget>(); const [action, setAction] = useState<GroupAction>();
  const treeRef = useRef<HTMLDivElement>(null); const restoreFocus = useRef<HTMLElement | null>(null);
  useEffect(() => { if (!open) setMenu(undefined); }, [open]);
  const sessions = state.sessions;
  const needle = query.toLocaleLowerCase();
  const list = sessions.filter(session => (filter !== 'favorite' || session.favorite) && (filter !== 'recent' || session.lastConnected) && `${session.name} ${session.host} ${session.username} ${session.group} ${session.tags.join(' ')}`.toLocaleLowerCase().includes(needle))
    .sort((a, b) => filter === 'recent' ? (b.lastConnected || 0) - (a.lastConnected || 0) : a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
  const allGroups = [...new Set([...state.groups, ...sessions.map(item => item.group)].filter(Boolean))];
  const visibleGroups = allGroups.filter(group => list.some(item => item.group === group) || (filter === 'all' && (!query || group.toLocaleLowerCase().includes(needle))));
  if (list.some(item => !item.group)) visibleGroups.push('');
  const openMenu = (x: number, y: number, element: HTMLElement, group?: string) => { restoreFocus.current = element; setMenu({ x, y, group }); };
  const closeMenu = () => { setMenu(undefined); restoreFocus.current?.focus({ preventScroll: true }); };
  const groupItems: MenuItem[] = menu?.group !== undefined ? [
    { label: '在此分组新建会话', icon: <Plus size={15}/>, run: () => onNewSession(menu.group) },
    ...(menu.group ? [{ label: '重命名分组', icon: <Pencil size={15}/>, run: () => setAction({ kind: 'rename', name: menu.group! }) },
      { label: '删除分组', icon: <Trash2 size={15}/>, danger: true, run: () => setAction({ kind: 'delete', name: menu.group! }) }] : []),
    { label: '新建目录（分组）', icon: <FolderPlus size={15}/>, run: () => setAction({ kind: 'create' }) }
  ] : [
    { label: '新建会话', icon: <Plus size={15}/>, run: () => onNewSession() },
    { label: '新建目录（分组）', icon: <FolderPlus size={15}/>, run: () => setAction({ kind: 'create' }) },
    { label: '导入会话', icon: <FolderInput size={15}/>, run: onImport },
    { label: '展开全部分组', icon: <ChevronDown size={15}/>, disabled: !visibleGroups.length, run: () => setCollapsed([]) },
    { label: '收起全部分组', icon: <ChevronRight size={15}/>, disabled: !visibleGroups.length, run: () => setCollapsed(visibleGroups) }
  ];
  return <SessionSidebarFrame open={open}><div className="session-manager-heading"><span>会话管理器</span><IconButton label="关闭会话管理器" onClick={onClose}><X size={12}/></IconButton></div>
    <div className="sidebar-search"><Search size={14}/><input ref={searchRef} aria-label="搜索会话" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索会话"/><kbd>⌘ K</kbd></div>
    <nav className="session-filters" aria-label="会话筛选"><button className={filter === 'all' ? 'selected' : ''} onClick={() => setFilter('all')}><LayoutGrid size={16}/><span>全部会话</span><small>{sessions.length}</small></button><button className={filter === 'favorite' ? 'selected' : ''} onClick={() => setFilter('favorite')}><Star size={16}/><span>收藏会话</span><small>{sessions.filter(item => item.favorite).length}</small></button><button className={filter === 'recent' ? 'selected' : ''} onClick={() => setFilter('recent')}><Clock3 size={16}/><span>最近连接</span></button></nav>
    <div className="sidebar-section-heading"><span>{filter === 'favorite' ? '收藏' : filter === 'recent' ? '最近使用' : '会话分组'}</span><div><IconButton label="新建分组" onClick={() => setAction({ kind: 'create' })}><FolderPlus size={14}/></IconButton><IconButton label="导入会话" onClick={onImport}><FolderInput size={14}/></IconButton><IconButton label="新建会话" onClick={() => onNewSession()}><Plus size={16}/></IconButton></div></div>
    <div ref={treeRef} className="session-tree" role="region" aria-label="会话分组列表" tabIndex={0} onContextMenu={event => { event.preventDefault(); openMenu(event.clientX, event.clientY, treeRef.current!); }} onKeyDown={event => {
      if (event.target === event.currentTarget && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) { event.preventDefault(); const box = event.currentTarget.getBoundingClientRect(); openMenu(box.x + 15, box.y + 25, event.currentTarget); }
    }}><button type="button" className="tree-root" aria-expanded={rootExpanded} onClick={() => setRootExpanded(current => !current)}>{rootExpanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}<Folder size={16}/><span>所有会话</span></button>
      {rootExpanded && <>{visibleGroups.map(group => <div className="session-group" key={`group:${group}`}><button className="group-heading" aria-expanded={!collapsed.includes(group)} onClick={() => setCollapsed(current => current.includes(group) ? current.filter(item => item !== group) : [...current, group])} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); openMenu(event.clientX, event.clientY, event.currentTarget, group); }} onKeyDown={event => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); event.stopPropagation(); const box = event.currentTarget.getBoundingClientRect(); openMenu(box.x + 20, box.bottom, event.currentTarget, group); }
      }}>{collapsed.includes(group) ? <ChevronRight size={12}/> : <ChevronDown size={12}/>}<Folder size={13}/><span>{group || (allGroups.includes('未分组') ? '未分组（默认）' : '未分组')}</span><small>{list.filter(item => item.group === group).length}</small></button>
        {!collapsed.includes(group) && <>{list.filter(item => item.group === group).map(session => { const live = connections.some(item => item.sessionId === session.id && item.status === 'ready'); return <div className={`session-item ${activeSessionId === session.id ? 'active' : ''}`} key={session.id} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); setMenu(undefined); onManage(session); }}><button className="session-connect" onClick={() => onConnect(session)} title={`连接 ${session.username}@${session.host}:${session.port}`}><span className="session-avatar" style={{ color: session.color }}><SystemIcon system={session.remoteSystem} size={23}/>{live && <i/>}</span><span className="session-item-text"><strong>{session.name}</strong><small>{session.username}@{session.host}</small></span></button><button className={`session-star ${session.favorite ? 'favorite' : ''}`} aria-label={session.favorite ? '取消收藏' : '收藏会话'} onClick={() => onFavorite(session)}><Star size={12} fill={session.favorite ? 'currentColor' : 'none'}/></button><button className="session-more" aria-label={`管理 ${session.name}`} onClick={() => onManage(session)}><MoreHorizontal size={15}/></button></div>; })}
          {!list.some(item => item.group === group) && <div className="group-empty">暂无会话</div>}</>}
      </div>)}
      {!visibleGroups.length && <div className="sidebar-empty"><Server size={23}/><p>{query ? '没有匹配的会话或分组' : filter === 'all' ? '还没有保存的会话' : filter === 'favorite' ? '收藏常用服务器，快速找到它们' : '连接记录将显示在这里'}</p>{!query && filter === 'all' && <button className="text-button" onClick={() => onNewSession()}>创建第一个连接 <ArrowRight size={12}/></button>}</div>}</>}
    </div><div className="sidebar-bottom"><button className="new-session-button" onClick={() => onNewSession()}><Plus size={15}/>新建会话<kbd>⌘ N</kbd></button><div className="sidebar-bottom-actions"><button onClick={onImport}><Upload size={13}/>导入</button><button onClick={onExport}><Download size={13}/>导出</button><button title="已知主机与指纹" onClick={onKnownHosts}><ShieldCheck size={14}/></button><button title="关于与快捷键" onClick={onAbout}><CircleHelp size={14}/></button></div></div>
    {menu && <SidebarMenu target={menu} items={groupItems} onClose={closeMenu}/>}
    {action && <GroupDialog action={action} count={action.kind === 'delete' ? sessions.filter(item => item.group === action.name).length : 0} api={api} onClose={() => setAction(undefined)} onSaved={(next, name) => {
      onState(next);
      if (action.kind === 'create') { setFilter('all'); setQuery(''); setCollapsed(current => current.filter(item => item !== name)); }
      else setCollapsed(current => action.kind === 'rename' ? current.map(item => item === action.name ? name! : item) : current.filter(item => item !== action.name));
    }}/>}
  </SessionSidebarFrame>;
}
