import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ChevronDown, ChevronRight, Columns2, Copy, FileCode2, Folder, FolderInput, LayoutGrid, LockKeyhole, LogOut, Moon, Pencil, Plug, Plus, Radio, RefreshCw, Search, Server, ShieldCheck, SlidersHorizontal, Star, Sun, Terminal as TerminalIcon, Trash2, Unplug, X, Check, Clock3, FileText, Sparkles, KeyRound, Minus, Maximize2, Minimize2 } from 'lucide-react';
import type { AppState, Bootstrap, ConnectionInfo, Credentials, Session, TransferTask } from '../shared/types';
import { Button, ErrorMessage, IconButton, Modal, Spinner, errorText, statusLabels, uid, requestCloseDialog } from './components/ui';
import { CredentialsDialog, pendingCredentials, SessionForm } from './components/SessionForm';
import { BroadcastPanel, disposeTerminal, fitTerminals, SplitDialog, TerminalWorkspace, writeTerminal, terminalSnapshot } from './components/Terminals';
import { FilesWorkspace } from './components/Files';
import { Transfers } from './components/Transfers';
import { DesktopChrome, QuickAddress, type DesktopMenu } from './components/DesktopChrome';
import { hasAppModifier } from './shortcuts';
import { AssistantPanel } from './components/AssistantPanel';
import { SessionSidebar } from './components/SessionSidebar';
import { KeyManager } from './components/KeyManager';
import { SessionExportDialog } from './components/SessionExportDialog';
import { TerminalPreferences } from './components/TerminalPreferences';
import { SystemIcon } from './components/SystemIcon';
import { TabContextMenu, type TabMenuItem } from './components/TabContextMenu';
import './workspace-controls.css';
import './tab-order.css';

function BrandMark({ size = 25 }: { size?: number }) { return <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M5 6.5 11 12l-6 5.5M14 17.5h6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/><path d="M19 6h8m-3-3 3 3-3 3M27 25H11m3-3-3 3 3 3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" opacity=".7"/></svg>; }
const TAB_DRAG_MIME = 'application/x-winshaw-terminal-tab';
export default function App({ onLogout }: { onLogout?: () => void } = {}) {
  const api = window.winshaw;
  const [boot, setBoot] = useState<Bootstrap | null>(null); const [state, setState] = useState<AppState | null>(null); const [bootError, setBootError] = useState(''); const [connections, setConnections] = useState<ConnectionInfo[]>([]); const [transfers, setTransfers] = useState<TransferTask[]>([]); const [activeId, setActiveId] = useState<string>(); const [focusId, setFocusId] = useState<string>(); const [splitId, setSplitId] = useState<string>(); const [workspace, setWorkspace] = useState<'terminal' | 'files'>('terminal'); const [searchOpen, setSearchOpen] = useState(false); const [splitOpen, setSplitOpen] = useState(false); const [composeOpen, setComposeOpen] = useState(false); const [targets, setTargets] = useState<string[]>([]); const [form, setForm] = useState<Session | 'new' | null>(null); const [credentialSession, setCredentialSession] = useState<Session | null>(null); const [sessionMenu, setSessionMenu] = useState<Session | null>(null); const [deleteSession, setDeleteSession] = useState<Session | null>(null); const [importOpen, setImportOpen] = useState(false); const [importWarnings, setImportWarnings] = useState<string[] | null>(null); const [importBusy, setImportBusy] = useState(false); const [toast, setToast] = useState<{ message: string; kind: 'error' | 'success' } | null>(null); const [knownHosts, setKnownHosts] = useState<Record<string, string> | null>(null); const [hostToForget, setHostToForget] = useState<string | null>(null); const [aboutOpen, setAboutOpen] = useState(false); const [fileRevision, setFileRevision] = useState(0);
  const [aiOpen, setAIOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [terminalMaximized, setTerminalMaximized] = useState(false);
  const [reconnecting, setReconnecting] = useState(false); const reconnectLock = useRef(false);
  const [sidebarOpen, setSidebarOpen] = useState(true); const [formPrefill, setFormPrefill] = useState<Partial<Session>>(); const [commandDraft, setCommandDraft] = useState<{ command: string; revision: number }>();
  const consumeCommandDraft = useCallback((draft: { command: string; revision: number }) => setCommandDraft(current => current === draft ? undefined : current), []);
  const closeCurrentTabRef = useRef<() => void>(() => {}); const openLocalShellRef = useRef<() => void>(() => {});
  const fontChanges = useRef<Promise<void>>(Promise.resolve());
  const tabDrag = useRef<{ id: string; token: string } | undefined>(undefined);
  const [tabDropId, setTabDropId] = useState<string>();
  const [tabMenu, setTabMenu] = useState<{ connectionId: string; x: number; y: number }>();
  const tabMenuRestoreFocus = useRef<HTMLElement | null>(null);
  const openTabMenu = useCallback((connection: ConnectionInfo, x: number, y: number, trigger: HTMLElement) => {
    tabMenuRestoreFocus.current = trigger; setTabMenu({ connectionId: connection.id, x, y });
  }, []);
  const closeTabMenu = useCallback((restoreFocus: boolean) => {
    setTabMenu(undefined);
    if (restoreFocus && tabMenuRestoreFocus.current?.isConnected) tabMenuRestoreFocus.current.focus({ preventScroll: true });
    tabMenuRestoreFocus.current = null;
  }, []);
  useEffect(() => { if (tabMenu && !connections.some(item => item.id === tabMenu.connectionId)) setTabMenu(undefined); }, [tabMenu, connections]);
  const endTabDrag = () => { tabDrag.current = undefined; setTabDropId(undefined); };
  const reorderTabs = (sourceId: string, targetId: string) => setConnections(previous => {
    const source = previous.find(item => item.id === sourceId);
    if (!source || sourceId === targetId || !previous.some(item => item.id === targetId)) return previous;
    const targetIndex = previous.findIndex(item => item.id === targetId);
    const next = previous.filter(item => item.id !== sourceId); next.splice(targetIndex, 0, source); return next;
  });
  const credentialReconnect = useRef<string | undefined>(undefined);
  const reconnectTabs = useRef(new Map<string, { oldId: string; wasSplit: boolean }>());
  const closedIds = useRef(new Set<string>()); const currentRef = useRef({ connections, targets }); currentRef.current = { connections, targets }; const searchRef = useRef<HTMLInputElement>(null); const currentState = useRef(state); currentState.current = state;
  const notify = useCallback((message: string, kind: 'error' | 'success' = 'error') => setToast({ message, kind }), []);
  const onError = useCallback((message: string) => notify(message), [notify]);
  const bootstrap = useCallback(async () => { setBootError(''); try { if (!api) throw new Error('请通过 winshaw macOS 桌面应用打开此工作区。'); const data = await api.bootstrap(); setBoot(data); setState(data.state); setConnections(previous => { const ids = new Set(previous.map(item => item.id)); return [...previous, ...data.connections.filter(item => !ids.has(item.id))]; }); setTransfers(data.transfers); if (data.connections.length) { setActiveId(data.connections[0].id); setFocusId(data.connections[0].id); } } catch (reason) { setBootError(errorText(reason)); } }, []);
  useEffect(() => {
    if (!api) { void bootstrap(); return; }
    const off = api.onEvent(event => {
      if (event.type === 'state') setState(event.state);
      else if (event.type === 'terminal' && !closedIds.current.has(event.connectionId)) writeTerminal(event.connectionId, event.data);
      else if (event.type === 'connection') {
        const connection = event.connection;
        if (closedIds.current.has(connection.id)) return;
        const replacement = connection.status === 'connecting' ? reconnectTabs.current.get(connection.sessionId) : undefined;
        if (replacement) {
          reconnectTabs.current.delete(connection.sessionId); closedIds.current.add(replacement.oldId); disposeTerminal(replacement.oldId);
          setConnections(previous => previous.some(item => item.id === replacement.oldId) ? previous.filter(item => item.id !== connection.id).map(item => item.id === replacement.oldId ? connection : item) : [...previous.filter(item => item.id !== connection.id), connection]);
          if (replacement.wasSplit) setSplitId(connection.id); else setActiveId(connection.id);
          setFocusId(connection.id);
        } else {
          setConnections(previous => { const exists = previous.some(item => item.id === connection.id); return exists ? previous.map(item => item.id === connection.id ? connection : item) : [...previous, connection]; });
          if (connection.status === 'connecting') { setActiveId(connection.id); setFocusId(connection.id); }
        }
        if (connection.status !== 'ready') setTargets(previous => previous.filter(id => id !== connection.id));
        if (connection.status === 'failed' && connection.error) notify(connection.error);
      } else if (event.type === 'transfer') {
        setTransfers(previous => previous.some(task => task.id === event.task.id) ? previous.map(task => task.id === event.task.id ? event.task : task) : [...previous, event.task]);
        if (event.task.status === 'completed') setFileRevision(value => value + 1);
      } else if (event.type === 'transfer-removed') {
        setTransfers(previous => previous.filter(task => task.id !== event.id));
      } else if (event.type === 'menu') {
        if (event.action !== 'close-tab' && document.querySelector('.terminal-preferences, .session-export')) return;
        if (event.action === 'terminal-preferences') {
          if (!document.querySelector('[role="dialog"]')) setPreferencesOpen(true);
        } else if (event.action === 'close-tab') closeCurrentTabRef.current(); else if (event.action === 'local-shell') openLocalShellRef.current(); else if (event.action === 'new-session') setForm('new'); else if (event.action === 'search') { setWorkspace('terminal'); setSearchOpen(true); } else setWorkspace(event.action);
      }
    });
    void bootstrap(); return () => off();
  }, [bootstrap, notify]);
  useEffect(() => { if (!toast) return; const timeout = setTimeout(() => setToast(null), toast.kind === 'error' ? 9000 : 3500); return () => clearTimeout(timeout); }, [toast]);
  useEffect(() => { if (state) document.documentElement.dataset.theme = state.settings.theme; }, [state?.settings.theme]);
  useEffect(() => { const frame = requestAnimationFrame(fitTerminals); return () => cancelAnimationFrame(frame); }, [workspace, splitId, composeOpen, sidebarOpen, aiOpen, terminalMaximized]);
  const settings = state?.settings;
  const saveSettings = useCallback(async (patch: Partial<AppState['settings']>) => { try { const next = await api.saveSettings(patch); currentState.current = next; setState(next); } catch (reason) { notify(errorText(reason)); } }, [notify]);
  useEffect(() => { const key = (event: KeyboardEvent) => { if (!hasAppModifier(event) || document.querySelector('.terminal-preferences, .session-export')) return; if (event.key === 'n') { event.preventDefault(); setForm('new'); } if (event.key === 'k') { event.preventDefault(); setTerminalMaximized(false); setSidebarOpen(true); requestAnimationFrame(() => searchRef.current?.focus()); } if (event.key === '1') { event.preventDefault(); setWorkspace('terminal'); } if (event.key === '2') { event.preventDefault(); setWorkspace('files'); } if (event.key === ',' && document.documentElement.dataset.runtime === 'web' && !document.querySelector('[role="dialog"]')) { event.preventDefault(); setPreferencesOpen(true); } }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, [saveSettings]);
  const adjustFontSize = useCallback((delta: -1 | 1) => {
    // Serialize held-key repeats so every adjustment sees the previous saved size.
    fontChanges.current = fontChanges.current.then(async () => {
      const current = currentState.current?.settings.fontSize || 13;
      const next = Math.max(10, Math.min(28, current + delta));
      if (next !== current) await saveSettings({ fontSize: next });
    });
  }, [saveSettings]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!hasAppModifier(event) || event.altKey || (event.metaKey && event.ctrlKey) || !['+', '=', '-'].includes(event.key)) return;
      const target = event.target as HTMLElement | null;
      const editable = target?.closest('input, textarea, select') || target?.isContentEditable;
      if ((editable && !target?.closest('.xterm')) || document.querySelector('[role="dialog"]')) return;
      event.preventDefault(); event.stopPropagation();
      adjustFontSize(event.key === '-' ? -1 : 1);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [adjustFontSize]);
  useEffect(() => {
    let accumulated = 0, last = 0;
    const wheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      if (!event.ctrlKey || event.metaKey || event.altKey || !target?.closest('.terminal-pane') || document.querySelector('[role="dialog"]') || !event.deltaY) return;
      event.preventDefault(); event.stopPropagation();
      const delta = event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 400 : 1);
      const now = performance.now();
      if (now - last > 250 || Math.sign(delta) !== Math.sign(accumulated)) accumulated = 0;
      accumulated += delta; last = now;
      if (Math.abs(accumulated) >= 40) { adjustFontSize(accumulated < 0 ? 1 : -1); accumulated = 0; }
    };
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    return () => window.removeEventListener('wheel', wheel, true);
  }, [adjustFontSize]);
  const connect = async (session: Session, credentials?: Credentials, replaceId?: string) => {
    const supplied = credentials || pendingCredentials.get(session.id); pendingCredentials.delete(session.id);
    if (!supplied && session.auth !== 'agent' && !session.savedKeyId && !session.hasSavedSecret) { credentialReconnect.current = replaceId; setCredentialSession(session); return; }
    setWorkspace('terminal');
    if (replaceId) reconnectTabs.current.set(session.id, { oldId: replaceId, wasSplit: replaceId === splitId });
    try { const connection = await api.connect(session.id, supplied); if (!closedIds.current.has(connection.id)) { setConnections(previous => previous.some(item => item.id === connection.id) ? previous.map(item => item.id === connection.id ? connection : item) : [...previous, connection]); if (!replaceId) { setActiveId(connection.id); setFocusId(connection.id); } } } catch (reason) { notify(errorText(reason)); } finally { if (replaceId) reconnectTabs.current.delete(session.id); }
  };
  // Matches Xshell: a new tab opens a login shell on this Mac instead of asking for an SSH target.
  const openLocalShell = async () => {
    setWorkspace('terminal');
    try { const connection = await api.openLocalShell(); if (!closedIds.current.has(connection.id)) { setConnections(previous => previous.some(item => item.id === connection.id) ? previous : [...previous, connection]); setActiveId(connection.id); setFocusId(connection.id); } } catch (reason) { notify(errorText(reason)); }
  };
  openLocalShellRef.current = () => void openLocalShell();
  const duplicateSSHChannel = async (connection: ConnectionInfo) => {
    if (connection.kind === 'local' || connection.status !== 'ready') return;
    setWorkspace('terminal');
    try {
      const next = await api.duplicateSSHChannel(connection.id);
      if (!closedIds.current.has(next.id)) {
        setConnections(previous => previous.some(item => item.id === next.id) ? previous.map(item => item.id === next.id ? next : item) : [...previous, next]);
        setActiveId(next.id); setFocusId(next.id);
      }
    } catch (reason) { notify(errorText(reason)); }
  };
  const duplicateSessionTab = async (connection: ConnectionInfo) => {
    if (connection.kind === 'local') { await openLocalShell(); return; }
    const session = currentState.current?.sessions.find(item => item.id === connection.sessionId);
    if (!session) { notify('原会话已删除，无法复制会话。'); return; }
    await connect(session);
  };
  const openTabProperties = (connection: ConnectionInfo) => {
    if (connection.kind === 'local') { setPreferencesOpen(true); return; }
    const session = currentState.current?.sessions.find(item => item.id === connection.sessionId);
    if (session) setForm(session);
    else notify('原会话已删除，无法打开属性。');
  };
  const [closingConnection, setClosingConnection] = useState<{ connection: ConnectionInfo; close: boolean } | null>(null);
  const actuallyCloseMany = async (toClose: ConnectionInfo[]) => {
    if (!toClose.length) return;
    const ids = new Set(toClose.map(item => item.id));
    const results = await Promise.allSettled(toClose.map(item => api.disconnect(item.id)));
    const failed = results.find((item): item is PromiseRejectedResult => item.status === 'rejected');
    if (failed) notify(errorText(failed.reason));
    for (const id of ids) { closedIds.current.add(id); disposeTerminal(id); }
    const rest = currentRef.current.connections.filter(item => !ids.has(item.id));
    setConnections(current => current.filter(item => !ids.has(item.id)));
    if (activeId && ids.has(activeId)) {
      const next = (splitId && !ids.has(splitId) ? rest.find(item => item.id === splitId) : undefined) || rest[0];
      setActiveId(next?.id); setFocusId(next?.id);
    } else if (focusId && ids.has(focusId)) setFocusId(activeId);
    if ((splitId && ids.has(splitId)) || (activeId && ids.has(activeId))) setSplitId(undefined);
    if (!rest.length) { setWorkspace('terminal'); setSearchOpen(false); }
    setTargets(current => current.filter(id => !ids.has(id)));
    setClosingConnection(current => current && ids.has(current.connection.id) ? null : current);
  };
  const actuallyClose = async (connection: ConnectionInfo) => { await actuallyCloseMany([connection]); };
  const closeTabs = async (toClose: ConnectionInfo[]) => {
    if (!toClose.length) return;
    try {
      // A newly enqueued transfer may arrive before React has rendered its queue event.
      const latest = await api.bootstrap();
      const busy = (id: string) => latest.transfers.some(task => ['running', 'queued', 'paused'].includes(task.status) && (task.source.connectionId === id || task.destination.connectionId === id));
      const safe = toClose.filter(item => !busy(item.id));
      const blocked = toClose.filter(item => busy(item.id));
      if (safe.length) await actuallyCloseMany(safe);
      if (blocked.length === 1) setClosingConnection({ connection: blocked[0], close: true });
      else if (blocked.length > 1) notify(`已跳过 ${blocked.length} 个仍有进行中文件传输的标签。`);
    } catch (reason) { notify(errorText(reason)); }
  };
  const closeTab = async (connection: ConnectionInfo) => { await closeTabs([connection]); };
  const disconnect = async (connection: ConnectionInfo, confirmed = false) => {
    if (!confirmed) { try { const latest = await api.bootstrap(); if (latest.transfers.some(task => ['running', 'queued', 'paused'].includes(task.status) && (task.source.connectionId === connection.id || task.destination.connectionId === connection.id))) { setClosingConnection({ connection, close: false }); return; } } catch (reason) { notify(errorText(reason)); return; } }
    try { await api.disconnect(connection.id); setClosingConnection(null); } catch (reason) { notify(errorText(reason)); }
  };
  const terminalInput = useCallback((id: string, data: string) => { const current = currentRef.current; const destinationIds = current.targets.length && current.targets.includes(id) ? current.targets : [id]; for (const destination of destinationIds) if (current.connections.some(item => item.id === destination && item.status === 'ready')) api.terminalWrite(destination, data); }, []);
  const toggleFavorite = async (session: Session) => { try { await api.saveSession({ ...session, favorite: !session.favorite }); } catch (reason) { notify(errorText(reason)); } };
  const duplicate = async (session: Session) => { setSessionMenu(null); setForm({ ...structuredClone(session), id: uid(), name: `${session.name} 副本`, hasSavedSecret: false, lastConnected: undefined }); };
  const removeSession = async () => { if (!deleteSession) return; try { await api.deleteSession(deleteSession.id); setDeleteSession(null); setSessionMenu(null); } catch (reason) { notify(errorText(reason)); } };
  const runImport = async (format: 'json' | 'openssh') => { setImportBusy(true); try { const result = await api.importSessions(format); if (result) { setImportOpen(false); if (result.warnings.length) setImportWarnings(result.warnings); notify(`已导入 ${result.sessions.length} 个会话`, 'success'); } } catch (reason) { notify(errorText(reason)); } finally { setImportBusy(false); } };
  const showHosts = async () => { try { setKnownHosts(await api.knownHosts()); } catch (reason) { notify(errorText(reason)); } };
  const forgetHost = async (host: string) => { try { await api.forgetHost(host); setKnownHosts(await api.knownHosts()); } catch (reason) { notify(errorText(reason)); } };
  const active = connections.find(item => item.id === activeId); const focused = connections.find(item => item.id === (focusId || activeId)); const activeSession = state?.sessions.find(item => item.id === active?.sessionId);
  const controlConnection = workspace === 'terminal' && focused && [activeId, splitId].includes(focused.id) ? focused : active;
  const controlSession = state?.sessions.find(item => item.id === controlConnection?.sessionId);
  const maximized = terminalMaximized && workspace === 'terminal' && !!active;
  const reconnectConnection = async (target: ConnectionInfo) => {
    const targetSession = target.kind === 'local' ? undefined : state?.sessions.find(item => item.id === target.sessionId);
    if ((!targetSession && target.kind !== 'local') || reconnectLock.current || ['ready', 'connecting', 'authenticating', 'closing'].includes(target.status)) return;
    reconnectLock.current = true; setReconnecting(true);
    try {
      if (target.kind === 'local') {
        const wasSplit = target.id === splitId;
        setWorkspace('terminal');
        const next = await api.openLocalShell();
        await api.disconnect(target.id);
        closedIds.current.add(target.id); disposeTerminal(target.id);
        setConnections(previous => previous.some(item => item.id === target.id) ? previous.filter(item => item.id !== next.id).map(item => item.id === target.id ? next : item) : [...previous.filter(item => item.id !== next.id), next]);
        if (wasSplit) setSplitId(next.id); else setActiveId(next.id);
        setFocusId(next.id);
      } else if (targetSession) await connect(targetSession, undefined, target.id);
    } catch (reason) { notify(errorText(reason)); } finally { reconnectLock.current = false; setReconnecting(false); }
  };
  const reconnectCurrent = async () => { if (controlConnection) await reconnectConnection(controlConnection); };
  const assistantConnection = workspace === 'terminal' && focused && [activeId, splitId].includes(focused.id) ? focused : active;
  const loadAIDraft = (command: string, connectionId: string) => {
    const target = connections.find(item => item.id === connectionId);
    if (!target || target.status !== 'ready' || assistantConnection?.id !== connectionId) { notify('原会话已切换或断开，请重新生成命令。'); return; }
    setTargets([]); setWorkspace('terminal'); setActiveId(connectionId); setFocusId(connectionId);
    if (connectionId === splitId) setSplitId(undefined);
    setCommandDraft({ command, revision: Date.now() }); setComposeOpen(true);
  };
  const closeCurrentTab = () => {
    if (tabMenu) { closeTabMenu(true); return; }
    if (requestCloseDialog()) return;
    const target = workspace === 'terminal' && focused && [activeId, splitId].includes(focused.id) ? focused : active;
    if (target) void closeTab(target);
  };
  closeCurrentTabRef.current = closeCurrentTab;
  if (!boot || !state || !settings) return <div className="boot-screen"><div className="boot-mark"><BrandMark size={35}/></div><strong>winshaw</strong>{bootError ? <><ErrorMessage error={bootError}/><Button onClick={() => void bootstrap()}>重试</Button></> : <><Spinner/><span>正在载入工作区…</span></>}</div>;
  const openAddress = (value: string) => {
    const saved = state.sessions.find(session => session.name.toLocaleLowerCase() === value.toLocaleLowerCase() || session.host.toLocaleLowerCase() === value.toLocaleLowerCase() || `${session.username}@${session.host}:${session.port}`.toLocaleLowerCase() === value.toLocaleLowerCase());
    if (saved) { void connect(saved); return; }
    try {
      if (/\s/.test(value) || /[;|&`$\\]/.test(value)) throw new Error('请输入会话名称或 SSH 地址，例如 user@host:22。');
      const url = new URL(value.startsWith('ssh://') ? value : `ssh://${value}`);
      if (url.protocol !== 'ssh:' || !url.hostname || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/')) throw new Error('请输入有效的 SSH 地址，例如 ssh://user@host:22。');
      const port = url.port ? Number(url.port) : 22;
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须在 1–65535 之间。');
      setFormPrefill({ name: url.hostname.replace(/^\[|\]$/g, ''), host: url.hostname.replace(/^\[|\]$/g, ''), username: decodeURIComponent(url.username), port }); setForm('new');
    } catch (reason) { notify(reason instanceof TypeError ? '请输入有效的 SSH 地址，例如 user@host:22。' : errorText(reason)); }
  };
  const exportLog = () => { if (focused) void api.exportLog(focused.id).then(result => { if (result) notify('终端日志已导出', 'success'); }).catch(reason => notify(errorText(reason))); };
  const changeTab = (step: number) => { const index = connections.findIndex(item => item.id === activeId); const next = connections[(index + step + connections.length) % connections.length]; if (next) { if (next.id === splitId) setSplitId(undefined); setActiveId(next.id); setFocusId(next.id); } };
  const toggleSidebar = () => {
    if (maximized) setTerminalMaximized(false);
    setSidebarOpen(maximized || !sidebarOpen);
  };
  const toggleAssistant = () => {
    if (maximized) setTerminalMaximized(false);
    setAIOpen(maximized || !aiOpen);
  };
  const menus: DesktopMenu[] = [
    { label: '文件', commands: [{ label: '新建会话', shortcut: '⌘N', run: () => setForm('new') }, { label: '新建本地终端', shortcut: '⌘T', run: () => void openLocalShell() }, { label: '导入会话', run: () => setImportOpen(true) }, { label: '导出会话', run: () => setExportOpen(true) }, { label: '关闭当前标签', shortcut: '⌘W', disabled: !active, run: closeCurrentTab }] },
    { label: '编辑', commands: [{ label: '编辑当前会话', disabled: !activeSession, run: () => { if (activeSession) setForm(activeSession); } }, { label: '搜索会话', shortcut: '⌘K', run: () => { setTerminalMaximized(false); setSidebarOpen(true); requestAnimationFrame(() => searchRef.current?.focus()); } }, { label: '搜索终端', shortcut: '⌘F', disabled: !active, run: () => { setWorkspace('terminal'); setSearchOpen(true); } }] },
    { label: '查看', commands: [{ label: '终端', checked: workspace === 'terminal', shortcut: '⌘1', run: () => setWorkspace('terminal') }, { label: '文件管理', checked: workspace === 'files', shortcut: '⌘2', run: () => setWorkspace('files') }, { label: '会话管理器', checked: sidebarOpen && !maximized, run: toggleSidebar }, { label: settings.theme === 'dark' ? '切换浅色主题' : '切换深色主题', run: () => void saveSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' }) }, { label: '增大终端字号', shortcut: '⌘+', run: () => adjustFontSize(1) }, { label: '减小终端字号', shortcut: '⌘−', run: () => adjustFontSize(-1) }] },
    { label: '工具', commands: [{ label: '终端设置…', shortcut: '⌘,', run: () => setPreferencesOpen(true) }, { label: 'SSH Key 管理', run: () => setKeysOpen(true) }, { label: 'AI 助手', checked: aiOpen && !maximized, run: toggleAssistant }, { label: '双终端分屏', disabled: !active, run: () => { setWorkspace('terminal'); setSplitOpen(true); } }, { label: '组合输入与广播', checked: composeOpen, run: () => { setWorkspace('terminal'); setComposeOpen(!composeOpen); } }, { label: '导出当前终端日志', disabled: !focused, run: exportLog }, { label: '已知主机与指纹', run: () => void showHosts() }] },
    { label: '标签', commands: [{ label: '新建本地终端', shortcut: '⌘T', run: () => void openLocalShell() }, { label: '添加连接', run: () => setForm('new') }, { label: '复制会话', disabled: !active || (active.kind !== 'local' && !activeSession), run: () => { if (active) void duplicateSessionTab(active); } }, { label: '复制 SSH 渠道', disabled: !active || active.kind === 'local' || active.status !== 'ready', run: () => { if (active) void duplicateSSHChannel(active); } }, { label: '下一个标签', disabled: connections.length < 2, run: () => changeTab(1) }, { label: '上一个标签', disabled: connections.length < 2, run: () => changeTab(-1) }, { label: '断开当前连接', disabled: active?.status !== 'ready', run: () => { if (active) void disconnect(active); } }, { label: '重新连接', disabled: (!activeSession && active?.kind !== 'local') || !active || reconnecting || ['ready', 'connecting', 'authenticating', 'closing'].includes(active.status), run: () => { if (active) void reconnectConnection(active); } }, { label: '属性', disabled: !active || (active.kind !== 'local' && !activeSession), run: () => { if (active) openTabProperties(active); } }] },
    { label: '窗口', commands: [{ label: sidebarOpen && !maximized ? '隐藏会话管理器' : '显示会话管理器', run: toggleSidebar }, { label: '结束分屏', disabled: !splitId, run: () => setSplitId(undefined) }, { label: composeOpen ? '隐藏组合输入' : '显示组合输入', run: () => { setWorkspace('terminal'); setComposeOpen(!composeOpen); } }] },
    { label: '帮助', commands: [{ label: '关于 winshaw 与快捷键', run: () => setAboutOpen(true) }] }
  ];
  const tabConnection = tabMenu ? connections.find(item => item.id === tabMenu.connectionId) : undefined;
  const tabSession = tabConnection && tabConnection.kind !== 'local' ? state.sessions.find(item => item.id === tabConnection.sessionId) : undefined;
  const tabIndex = tabConnection ? connections.findIndex(item => item.id === tabConnection.id) : -1;
  const tabMenuItems: TabMenuItem[] = tabConnection ? [
    { label: '复制会话', icon: <Copy size={15}/>, disabled: tabConnection.kind !== 'local' && !tabSession, run: () => void duplicateSessionTab(tabConnection) },
    ...(tabConnection.kind !== 'local' ? [{ label: '复制 SSH 渠道', icon: <TerminalIcon size={15}/>, disabled: tabConnection.status !== 'ready', run: () => void duplicateSSHChannel(tabConnection) }] : []),
    { label: '重新连接', icon: <RefreshCw size={15}/>, separatorBefore: true, disabled: (tabConnection.kind !== 'local' && !tabSession) || reconnecting || ['ready', 'connecting', 'authenticating', 'closing'].includes(tabConnection.status), run: () => void reconnectConnection(tabConnection) },
    { label: '断开连接', icon: <Unplug size={15}/>, disabled: !['ready', 'connecting', 'authenticating'].includes(tabConnection.status), run: () => void disconnect(tabConnection) },
    { label: '关闭标签', icon: <X size={15}/>, separatorBefore: true, run: () => void closeTab(tabConnection) },
    { label: '关闭其他标签', icon: <X size={15}/>, disabled: connections.length <= 1, run: () => void closeTabs(connections.filter(item => item.id !== tabConnection.id)) },
    { label: '关闭右侧标签', icon: <X size={15}/>, disabled: tabIndex < 0 || tabIndex >= connections.length - 1, run: () => void closeTabs(connections.slice(tabIndex + 1)) },
    { label: '属性', icon: <SlidersHorizontal size={15}/>, separatorBefore: true, disabled: tabConnection.kind !== 'local' && !tabSession, run: () => openTabProperties(tabConnection) },
  ] : [];
  return <div className={`app-shell ${maximized ? 'terminal-maximized' : ''}`}><header className="titlebar"><div className="traffic-space"/><BrandMark size={17}/><span className="titlebar-name">winshaw</span><span className="titlebar-context">{active ? `${active.name} — ${active.host}` : 'SSH 终端与 SFTP'}</span><QuickAddress sessions={state.sessions} onAddress={openAddress}/><div className="titlebar-controls"><IconButton label="切换会话管理器" active={sidebarOpen && !maximized} onClick={toggleSidebar}><LayoutGrid size={15}/></IconButton><IconButton label={settings.theme === 'dark' ? '切换浅色主题' : '切换深色主题'} onClick={() => void saveSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })}>{settings.theme === 'dark' ? <Sun size={14}/> : <Moon size={14}/>}</IconButton><Button tone={aiOpen && !maximized ? "primary" : ""} onClick={toggleAssistant}><Sparkles size={15}/>AI 助手</Button>{onLogout && <IconButton label="退出登录" onClick={onLogout}><LogOut size={14}/></IconButton>}</div></header>
    <DesktopChrome menus={menus}><div className="workspace-toolbar"><div className="connection-actions" role="group" aria-label="当前连接操作"><button type="button" className="button connection-action" aria-label="断开当前连接" disabled={!controlConnection || !['ready', 'connecting', 'authenticating'].includes(controlConnection.status)} onClick={() => { if (controlConnection) void disconnect(controlConnection); }}><Unplug size={15}/><span>断开</span></button><button type="button" className="button connection-action" aria-label="重新连接" disabled={(!controlSession && controlConnection?.kind !== 'local') || !controlConnection || reconnecting || ['ready', 'connecting', 'authenticating', 'closing'].includes(controlConnection.status)} onClick={() => void reconnectCurrent()}><RefreshCw size={15}/><span>重新连接</span></button></div><span className="toolbar-separator"/><IconButton label="SSH Key 管理" onClick={() => setKeysOpen(true)}><KeyRound size={15}/></IconButton><IconButton label="新建会话" onClick={() => setForm('new')}><Plus size={15}/></IconButton><IconButton label="导入会话" onClick={() => setImportOpen(true)}><FolderInput size={15}/></IconButton><span className="toolbar-separator"/><div className="workspace-switch"><button className={workspace === 'terminal' ? 'selected' : ''} onClick={() => setWorkspace('terminal')}><TerminalIcon size={15}/>终端<kbd>⌘1</kbd></button><button className={workspace === 'files' ? 'selected' : ''} onClick={() => setWorkspace('files')}><Folder size={15}/>文件<kbd>⌘2</kbd></button></div>{active && <><span className="toolbar-separator"/><span className="connection-address"><span className={`status-dot ${active.status}`}/>{active.username}@{active.host}</span></>}<div className="spacer"/>{workspace === 'terminal' && <><IconButton label="搜索终端 ⌘F" disabled={!active} active={searchOpen} onClick={() => setSearchOpen(!searchOpen)}><Search size={15}/></IconButton><IconButton label={splitId ? '结束分屏' : '双终端分屏'} disabled={!active} active={!!splitId} onClick={() => { if (splitId) setSplitId(undefined); else setSplitOpen(true); }}><Columns2 size={15}/></IconButton><IconButton label="组合输入与广播" active={composeOpen} onClick={() => setComposeOpen(!composeOpen)}><Radio size={15}/></IconButton><IconButton label="导出当前终端日志" disabled={!focused} onClick={() => { if (focused) void api.exportLog(focused.id).then(result => { if (result) notify('终端日志已导出', 'success'); }).catch(reason => notify(errorText(reason))); }}><ArrowDownToLine size={15}/></IconButton><span className="toolbar-separator"/><IconButton label="减小终端字号" disabled={settings.fontSize <= 10} onClick={() => adjustFontSize(-1)}><Minus size={15}/></IconButton><select className="font-size-select" aria-label="终端字号" value={settings.fontSize} onChange={event => void saveSettings({ fontSize: Number(event.target.value) })}>{Array.from({ length: 19 }, (_, index) => index + 10).map(size => <option value={size} key={size}>{size}px</option>)}</select><IconButton label="增大终端字号" disabled={settings.fontSize >= 28} onClick={() => adjustFontSize(1)}><Plus size={15}/></IconButton><IconButton label={maximized ? '还原终端' : '最大化终端'} active={maximized} disabled={!active} onClick={() => setTerminalMaximized(!maximized)}>{maximized ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}</IconButton></>}</div></DesktopChrome>
    <div className="app-body"><SessionSidebar open={sidebarOpen} state={state} connections={connections} activeSessionId={active?.sessionId} searchRef={searchRef} api={api} onState={setState} onClose={() => setSidebarOpen(false)} onNewSession={group => { setFormPrefill(group === undefined ? undefined : { group }); setForm('new'); }} onConnect={session => void connect(session)} onManage={setSessionMenu} onFavorite={session => void toggleFavorite(session)} onImport={() => setImportOpen(true)} onExport={() => setExportOpen(true)} onKnownHosts={() => void showHosts()} onAbout={() => setAboutOpen(true)}/><main className="main-workspace"><div className="tabbar"><div className="tabs-scroll">{connections.length ? connections.map(connection => <div className={`connection-tab ${connection.id === activeId ? 'active' : ''} ${tabDropId === connection.id ? 'tab-drop-target' : ''}`} key={connection.id} draggable onContextMenu={event => { event.preventDefault(); event.stopPropagation(); openTabMenu(connection, event.clientX, event.clientY, (event.currentTarget.querySelector('.tab-select') as HTMLElement) || event.currentTarget); }} onDragStart={event => { setTabMenu(undefined); if ((event.target as HTMLElement).closest('.tab-close')) { event.preventDefault(); return; } const token = crypto.randomUUID(); tabDrag.current = { id: connection.id, token }; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData(TAB_DRAG_MIME, token); }} onDragOver={event => { if (!event.dataTransfer.types.includes(TAB_DRAG_MIME) || !tabDrag.current || !connections.some(item => item.id === tabDrag.current?.id)) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setTabDropId(connection.id); }} onDragLeave={() => setTabDropId(current => current === connection.id ? undefined : current)} onDrop={event => { if (!event.dataTransfer.types.includes(TAB_DRAG_MIME)) return; event.preventDefault(); const source = tabDrag.current; if (source && event.dataTransfer.getData(TAB_DRAG_MIME) === source.token) reorderTabs(source.id, connection.id); endTabDrag(); }} onDragEnd={endTabDrag}><button className="tab-select" onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); event.stopPropagation(); const box = event.currentTarget.getBoundingClientRect(); openTabMenu(connection, box.left + 12, box.bottom + 2, event.currentTarget); } }} onClick={() => { if (connection.id === splitId) setSplitId(undefined); setActiveId(connection.id); setFocusId(connection.id); }}><span className={`status-dot ${connection.status}`}/><span>{connection.name}</span></button><button className="tab-close" title="关闭连接" aria-label={`关闭连接 ${connection.name}`} onClick={() => void closeTab(connection)}><X size={12}/></button></div>) : <div className="welcome-tab"><TerminalIcon size={14}/>开始使用</div>}</div><IconButton label="新建本地终端 ⌘T" onClick={() => void openLocalShell()}><Plus size={16}/></IconButton><div className="tabbar-end">{connections.length > 0 && <span>{connections.filter(item => item.status === 'ready').length} 个在线</span>}</div></div>{targets.length > 0 && <div className="broadcast-banner"><Radio size={13}/><strong>广播已启用</strong><span>在已选终端输入时将同步发送到 {targets.length} 个目标</span><button onClick={() => { setComposeOpen(true); }}>查看目标</button><button onClick={() => setTargets([])}><X size={12}/>停用</button></div>}<div className="workspace-content">{!connections.length && workspace === 'terminal' ? <div className="quick-start"><header><div className="quick-start-brand"><BrandMark size={30}/><h1>winshaw</h1><span>SSH 终端与 SFTP 文件工作区</span></div><div className="quick-start-actions"><Button onClick={() => setForm('new')}><Plus size={14}/>新建会话</Button><Button onClick={() => setImportOpen(true)}><FolderInput size={14}/>导入会话</Button></div></header><section><h2><Clock3 size={14}/>最近连接</h2>{state.sessions.filter(item => item.lastConnected).sort((a, b) => (b.lastConnected || 0) - (a.lastConnected || 0)).slice(0, 6).map(session => <button className="quick-start-session" key={session.id} onClick={() => void connect(session)}><SystemIcon system={session.remoteSystem} size={19}/><strong>{session.name} · SSH</strong><span>{session.username}@{session.host}:{session.port}</span><ChevronRight size={13}/></button>)}{!state.sessions.some(item => item.lastConnected) && <p className="quick-start-note">连接过的会话将显示在这里。</p>}</section><section><h2><Folder size={14}/>已保存的会话 <small>{state.sessions.length}</small></h2>{state.sessions.slice(0, 8).map(session => <button className="quick-start-session" key={session.id} onClick={() => void connect(session)}><SystemIcon system={session.remoteSystem} size={19}/><strong>{session.name} · SSH</strong><span>{session.username}@{session.host}</span><ChevronRight size={13}/></button>)}{!state.sessions.length && <p className="quick-start-note">使用工具栏的“新建会话”添加 SSH 服务器，或导入已有配置。</p>}</section><footer><LockKeyhole size={12}/>SSH2 · SFTP<span className="spacer"/><button className="text-button" onClick={() => setAboutOpen(true)}>快捷键与关于</button></footer></div> : <TerminalWorkspace connections={connections} activeId={activeId} splitId={splitId} settings={settings} api={api} onInput={terminalInput} searchOpen={searchOpen} setSearchOpen={setSearchOpen} focusId={focusId} setFocusId={setFocusId} visible={workspace === 'terminal'} onTabContextMenu={openTabMenu}/>}
      <FilesWorkspace api={api} state={state} home={boot.home} connection={active?.kind === 'local' ? undefined : active} session={activeSession} onError={onError} refresh={fileRevision} visible={workspace === 'files'}/>
      </div>{workspace === 'terminal' && <div className="quick-command-strip"><button className="quick-command-label" onClick={() => setComposeOpen(!composeOpen)}><FileCode2 size={13}/>快速命令</button>{state.snippets.map(snippet => <button key={snippet.id} aria-label={`载入命令片段 ${snippet.name}`} title={`载入命令片段 ${snippet.name}`} onClick={() => { setCommandDraft({ command: snippet.command, revision: Date.now() }); setComposeOpen(true); }}><FileText size={12}/>{snippet.name}</button>)}{!state.snippets.length && <span>在组合输入中保存常用命令片段</span>}<div className="spacer"/><IconButton label="展开快速命令" active={composeOpen} onClick={() => setComposeOpen(!composeOpen)}><ChevronDown size={13}/></IconButton></div>}{composeOpen && workspace === 'terminal' && <BroadcastPanel commandDraft={commandDraft} onDraftConsumed={consumeCommandDraft} connections={connections} targets={targets} setTargets={setTargets} snippets={state.snippets} api={api} onClose={() => { setComposeOpen(false); setTargets([]); }} onError={onError}/>}<Transfers tasks={transfers} api={{ ...api, controlTransfer: async (id, action) => { await api.controlTransfer(id, action); if (action === 'remove') setTransfers(current => current.filter(task => task.id !== id)); } }} onError={onError}/></main><AssistantPanel api={api} open={aiOpen} connection={assistantConnection} contextSnapshot={source => assistantConnection?.status === "ready" ? terminalSnapshot(assistantConnection.id, source) : ""} onDraft={loadAIDraft} onClose={() => setAIOpen(false)}/></div><footer className="statusbar"><span><span className={`status-dot ${active?.status || 'disconnected'}`}/>{active ? statusLabels[active.status] : '未连接'}</span>{active && <span>{active.username}@{active.host}</span>}<div className="spacer"/><span><LockKeyhole size={10}/>机密安全存储</span><span>UTF-8</span><span>winshaw {boot.version}</span></footer>
    {form && <SessionForm prefill={formPrefill} initial={form === 'new' ? undefined : form} sessions={state.sessions} groups={state.groups} api={api} onClose={() => { setForm(null); setFormPrefill(undefined); }} onSaved={(session, shouldConnect) => { setState(current => current ? { ...current, sessions: [...current.sessions.filter(item => item.id !== session.id), session] } : current); if (shouldConnect) void connect(session); else notify('会话已保存', 'success'); }}/>}
    {preferencesOpen && <TerminalPreferences settings={settings} onSave={saveSettings} onClose={() => setPreferencesOpen(false)}/>}
    {keysOpen && <KeyManager api={api} sessions={state.sessions} onClose={() => setKeysOpen(false)}/>}
    {credentialSession && <CredentialsDialog session={credentialSession} onClose={() => { credentialReconnect.current = undefined; setCredentialSession(null); }} onConnect={credentials => { const session = credentialSession, replaceId = credentialReconnect.current; credentialReconnect.current = undefined; setCredentialSession(null); void connect(session, credentials, replaceId); }}/>}
    {sessionMenu && <Modal title={sessionMenu.name} onClose={() => setSessionMenu(null)}><div className="modal-body"><div className="session-detail-card"><SystemIcon system={sessionMenu.remoteSystem} size={25}/><strong>{sessionMenu.username}@{sessionMenu.host}:{sessionMenu.port}</strong><span>{sessionMenu.group} · {{ password: '密码认证', key: '私钥认证', agent: 'SSH Agent' }[sessionMenu.auth]}</span>{sessionMenu.tags.length > 0 && <small>{sessionMenu.tags.join(' · ')}</small>}</div><div className="session-menu-actions"><Button tone="primary" onClick={() => { setSessionMenu(null); void connect(sessionMenu); }}><Plug size={15}/>连接</Button><Button onClick={() => { setForm(sessionMenu); setSessionMenu(null); }}><Pencil size={15}/>编辑会话</Button><Button onClick={() => void duplicate(sessionMenu)}><Copy size={15}/>复制会话</Button><Button onClick={() => { void toggleFavorite(sessionMenu); setSessionMenu(null); }}><Star size={15}/>{sessionMenu.favorite ? '取消收藏' : '加入收藏'}</Button><Button tone="danger-subtle" onClick={() => { setDeleteSession(sessionMenu); setSessionMenu(null); }}><Trash2 size={15}/>删除会话</Button></div></div></Modal>}
    {deleteSession && <Modal title="删除保存的会话？" onClose={() => setDeleteSession(null)}><div className="modal-body"><p>将从本机删除「{deleteSession.name}」的配置及保存的凭据。</p><p className="muted small">正在打开的连接可继续使用，服务器上的文件不受影响。</p></div><footer className="modal-footer"><Button onClick={() => setDeleteSession(null)}>取消</Button><Button tone="danger" onClick={() => void removeSession()}>删除会话</Button></footer></Modal>}
    {exportOpen && <SessionExportDialog groups={state.groups} sessions={state.sessions}
      onClose={() => setExportOpen(false)} onExport={async selection => {
        const saved = await api.exportSessions(selection);
        if (saved) notify('所选会话配置已导出', 'success');
        return saved;
      }}/>}
    {importOpen && <Modal title="导入会话" onClose={() => { if (!importBusy) setImportOpen(false); }}><div className="modal-body"><p className="muted">选择本机配置文件，导入为新的会话。</p><button className="import-option" disabled={importBusy} onClick={() => void runImport('json')}><FileCode2 size={24}/><span><strong>winshaw JSON</strong><small>导入导出的会话配置，不包含机密</small></span><ChevronRight size={16}/></button><button className="import-option" disabled={importBusy} onClick={() => void runImport('openssh')}><FileText size={24}/><span><strong>OpenSSH config</strong><small>支持基础 Host / HostName / User / Port 等字段</small></span><ChevronRight size={16}/></button><p className="muted small">不支持的字段会列出提醒，不会执行 ProxyCommand 等外部命令。</p>{importBusy && <Spinner/>}</div></Modal>}
    {importWarnings && <Modal title="导入提醒" onClose={() => setImportWarnings(null)}><div className="modal-body"><p>导入已完成，请检查以下配置差异：</p><ul className="warning-list">{importWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div><footer className="modal-footer"><Button tone="primary" onClick={() => setImportWarnings(null)}>我已了解</Button></footer></Modal>}
    {splitOpen && <SplitDialog connections={connections} activeId={activeId} onSelect={id => { setSplitId(id); setSplitOpen(false); }} onClose={() => setSplitOpen(false)}/>}
    {knownHosts && <Modal title="已知主机与指纹" onClose={() => setKnownHosts(null)} wide><div className="modal-body"><p className="muted small">移除后，下次连接将重新要求你核对服务器指纹。请通过可信渠道核对变更。</p>{Object.entries(knownHosts).length ? Object.entries(knownHosts).map(([host, fingerprint]) => <div className="known-host" key={host}><ShieldCheck size={17}/><div><strong>{host}</strong><code>{fingerprint}</code></div><Button tone="danger-subtle" onClick={() => { setHostToForget(host); }}>移除</Button></div>) : <div className="empty-note">还没有信任的服务器。首次连接确认后将显示在这里。</div>}</div></Modal>}
    {hostToForget && <Modal title="移除此主机的信任记录？" onClose={() => setHostToForget(null)}><div className="modal-body"><p>{hostToForget}</p><p className="muted">下次连接必须重新确认指纹。仅在通过可信渠道核对主机身份后继续。</p></div><footer className="modal-footer"><Button onClick={() => setHostToForget(null)}>取消</Button><Button tone="danger" onClick={() => { void forgetHost(hostToForget); setHostToForget(null); }}>移除记录</Button></footer></Modal>}
    {aboutOpen && <Modal title="关于 winshaw" onClose={() => setAboutOpen(false)}><div className="modal-body"><div className="about-brand"><TerminalIcon size={32}/><h2>winshaw <span>R1</span></h2><p>SSH 终端与 SFTP 文件工作区</p><small>版本 {boot.version} · macOS</small></div><div className="shortcut-list">{[['⌘ W', '关闭当前标签 / 对话框'], ['⇧ ⌘ W', '关闭窗口'], ['⌘ Q', '退出应用'], ['⌘ N', '新建会话'], ['⌘ K', '搜索会话'], ['⌘ 1 / ⌘ 2', '切换终端 / 文件'], ['⌘ F', '搜索当前终端'], ['⌘ ,', '终端设置'], ['⌘ + / ⌘ −', '调整终端字号'], ['⌃ 滚轮', '调整终端字号'], ['⌘ S', '保存远端文本'], ['⌘ 点击 / ⇧ 点击', '文件多选 / 连续选择']].map(([key, text]) => <div key={key}><span>{text}</span><kbd>{key}</kbd></div>)}</div><p className="muted small">R1 提供 SSH2、双终端分屏、显式广播、SFTP 与传输队列。FTP、任意布局与目录同步在后续阶段规划中。</p></div></Modal>}
    {closingConnection && <Modal title={closingConnection.close ? "断开连接并关闭标签？" : "断开当前连接？"} onClose={() => setClosingConnection(null)}><div className="modal-body"><p>「{closingConnection.connection.name}」仍有传输任务。断开后，相关传输将停止并显示失败状态。</p></div><footer className="modal-footer"><Button onClick={() => setClosingConnection(null)}>保留连接</Button><Button tone="danger" onClick={() => { if (closingConnection.close) void actuallyClose(closingConnection.connection); else void disconnect(closingConnection.connection, true); }}>{closingConnection.close ? "断开并关闭" : "断开连接"}</Button></footer></Modal>}
    {tabMenu && tabConnection && <TabContextMenu x={tabMenu.x} y={tabMenu.y} caption={`${tabConnection.name} · ${tabConnection.username}@${tabConnection.host}`} items={tabMenuItems} onClose={closeTabMenu}/>}
    {toast && <div className={`toast ${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>{toast.kind === 'success' ? <Check size={16}/> : <ShieldCheck size={16}/>}<span>{toast.message}</span><IconButton label="关闭通知" onClick={() => setToast(null)}><X size={13}/></IconButton></div>}
  </div>;
}
