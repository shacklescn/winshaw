import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { ArrowDown, ArrowUp, Search, X, Radio, Send, Plus, Trash2, Code2, Save, Columns2 } from 'lucide-react';
import type { ConnectionInfo, Settings, Snippet, WinshawAPI } from '../../shared/types';
import { Button, ErrorMessage, Field, IconButton, Modal, errorText, uid } from './ui';
import { hasAppModifier } from '../shortcuts';

const registry = new Map<string, { terminal?: Terminal; backlog: string[]; search?: SearchAddon; fit?: () => void }>();
function entry(id: string) { let item = registry.get(id); if (!item) { item = { backlog: [] }; registry.set(id, item); } return item; }
export function writeTerminal(id: string, data: string) { const item = entry(id); if (item.terminal) item.terminal.write(data); else { item.backlog.push(data); if (item.backlog.length > 2000) item.backlog.shift(); } }
export function disposeTerminal(id: string) { registry.delete(id); }
export function fitTerminals() { for (const value of registry.values()) value.fit?.(); }
export function terminalSnapshot(id: string, source: 'selection' | 'recent'): string {
  const terminal = registry.get(id)?.terminal;
  if (!terminal) return '';
  if (source === 'selection') return terminal.getSelection().slice(-12000);
  const buffer = terminal.buffer.active;
  const lines: string[] = [];
  let length = 0;
  for (let index = Math.min(buffer.length - 1, buffer.baseY + buffer.cursorY); index >= 0 && length < 12000; index--) {
    const text = buffer.getLine(index)?.translateToString(true) || '';
    lines.push(text); length += text.length + 1;
  }
  return lines.reverse().join('\n').slice(-12000);
}
const terminalTheme = (_theme: Settings['theme']) => ({ background: '#283033', foreground: '#e3e5e5', cursor: '#19ed19', selectionBackground: '#397caa', black: '#1d2528', red: '#ee7775', green: '#6bdb80', yellow: '#e1d17c', blue: '#50a9ed', magenta: '#bc92d8', cyan: '#6acbd3', white: '#e3e5e5', brightBlack: '#899296', brightRed: '#ff9693', brightGreen: '#9ae8a7', brightYellow: '#f6e4a1', brightBlue: '#8ac5f3', brightMagenta: '#dab6ef', brightCyan: '#a0e5e6', brightWhite: '#ffffff' });

function TerminalSurface({ connection, settings, visible, api, onInput, onSearch, focused, onFocus, onTabContextMenu }: { connection: ConnectionInfo; settings: Settings; visible: boolean; api: WinshawAPI; onInput: (id: string, data: string) => void; onSearch: () => void; focused: boolean; onFocus: () => void; onTabContextMenu?: (connection: ConnectionInfo, x: number, y: number, trigger: HTMLElement) => void }) {
  const container = useRef<HTMLDivElement>(null);
  const lastWheelEvent = useRef<WheelEvent | null>(null);
  const [scrolledBack, setScrolledBack] = useState(false);
  const latest = useRef({ onInput, onSearch, onFocus, connection }); latest.current = { onInput, onSearch, onFocus, connection };
  useEffect(() => {
    const node = container.current!;
    const item = entry(connection.id);
    // Keep colored directory names readable against server-supplied ANSI backgrounds.
    const terminal = new Terminal({ fontFamily: '"SFMono-Regular", "SF Mono", Menlo, Monaco, Consolas, monospace', fontSize: settings.fontSize, lineHeight: 1.22, cursorBlink: true, cursorStyle: 'block', scrollback: 20000, allowProposedApi: false, theme: terminalTheme(settings.theme), minimumContrastRatio: 4.5, macOptionIsMeta: true, convertEol: false });
    const fit = new FitAddon(); const search = new SearchAddon();
    terminal.loadAddon(fit); terminal.loadAddon(search); terminal.loadAddon(new WebLinksAddon());
    terminal.open(node); item.terminal = terminal; item.search = search;
    for (const data of item.backlog) terminal.write(data); item.backlog = [];
    const fitNow = () => { if (node.clientWidth > 0 && node.clientHeight > 0) { try { fit.fit(); api.terminalResize(connection.id, terminal.cols, terminal.rows); } catch { /* Geometry can be zero during a workspace transition. */ } } };
    item.fit = fitNow;
    const observer = new ResizeObserver(fitNow); observer.observe(node);
    const dataSubscription = terminal.onData(data => {
      if (latest.current.connection.status !== 'ready') return;
      // xterm emits mouse reports and optional direction keys synchronously inside the wheel listener.
      // eventPhase resets to NONE after dispatch, so later typing and pastes follow keyboard broadcasting.
      if (lastWheelEvent.current && lastWheelEvent.current.eventPhase !== Event.NONE) api.terminalWrite(connection.id, data);
      else latest.current.onInput(connection.id, data);
    });
    const binarySubscription = terminal.onBinary(data => {
      if (latest.current.connection.status === 'ready') api.terminalWriteBinary(connection.id, data);
    });
    terminal.attachCustomKeyEventHandler(event => { if (hasAppModifier(event) && event.key.toLowerCase() === 'f') { if (event.type === 'keydown') latest.current.onSearch(); return false; } return true; });
    const focus = () => latest.current.onFocus(); node.addEventListener('focusin', focus);
    fitNow();
    return () => { observer.disconnect(); dataSubscription.dispose(); binarySubscription.dispose(); node.removeEventListener('focusin', focus); terminal.dispose(); if (registry.get(connection.id) === item) { item.terminal = undefined; item.fit = undefined; item.search = undefined; } };
    // Terminal lifetimes are tied to connection IDs, never to tab or workspace selection.
  }, [connection.id, api]);
  useEffect(() => {
    const terminal = registry.get(connection.id)?.terminal;
    if (!terminal) return;
    terminal.attachCustomWheelEventHandler(event => {
      // Without a wheel-reporting protocol, xterm turns alternate-screen scrolling into Up/Down keys.
      const tracking = terminal.modes.mouseTrackingMode;
      const reportsWheel = tracking !== 'none' && tracking !== 'x10';
      lastWheelEvent.current = event;
      return reportsWheel || terminal.buffer.active.type === 'normal' || settings.terminalWheelSendsArrows;
    });
  }, [connection.id, api, settings.terminalWheelSendsArrows]);
  useEffect(() => {
    const terminal = registry.get(connection.id)?.terminal;
    if (!terminal) return;
    let wasScrolledBack: boolean | undefined;
    const update = () => {
      const buffer = terminal.buffer.active;
      const scrolled = buffer.type === 'normal' && buffer.viewportY < buffer.baseY;
      if (scrolled !== wasScrolledBack) {
        wasScrolledBack = scrolled;
        setScrolledBack(scrolled);
      }
    };
    update();
    const scroll = terminal.onScroll(update);
    const resize = terminal.onResize(update);
    // Erasing saved lines (CSI 3 J) changes the viewport without a public scroll event.
    const parsed = terminal.onWriteParsed(update);
    return () => { scroll.dispose(); resize.dispose(); parsed.dispose(); };
  }, [connection.id, api]);
  useEffect(() => { const terminal = entry(connection.id).terminal; if (terminal) { terminal.options.fontSize = settings.fontSize; terminal.options.theme = terminalTheme(settings.theme); entry(connection.id).fit?.(); } }, [settings.fontSize, settings.theme, connection.id]);
  useEffect(() => { if (visible) { const frame = requestAnimationFrame(() => { entry(connection.id).fit?.(); if (focused) entry(connection.id).terminal?.focus(); }); return () => cancelAnimationFrame(frame); } }, [visible, focused, connection.id]);
  useEffect(() => {
    if (connection.status !== 'ready' || !visible) return;
    const frame = requestAnimationFrame(() => entry(connection.id).fit?.());
    return () => cancelAnimationFrame(frame);
  }, [connection.status, visible, connection.id]);
  const scrollToBottom = () => {
    const terminal = registry.get(connection.id)?.terminal;
    terminal?.scrollToBottom();
    terminal?.focus();
  };
  return <div className={`terminal-pane ${focused ? 'focused' : ''}`} style={{ display: visible ? undefined : 'none' }} onMouseDown={onFocus}>
    <div className="terminal-pane-label" onContextMenu={event => {
      if ((event.target as HTMLElement).closest('button') || !onTabContextMenu) return;
      event.preventDefault();
      onTabContextMenu(connection, event.clientX, event.clientY, event.currentTarget);
    }}>
      <span className={`status-dot ${connection.status}`}/>
      <span>{connection.username}@{connection.host}</span>
      {scrolledBack
        ? <button type="button" className="terminal-scroll-end" onClick={scrollToBottom}><ArrowDown size={13} aria-hidden="true"/>回到底部</button>
        : <span className="terminal-protocol">{connection.kind === 'local' ? '本地 Shell' : 'SSH2'} · xterm-256color</span>}
    </div>
    <div className="terminal-mount" ref={container}/>
    {connection.status !== 'ready' && <div className="terminal-state">
      <span className={`status-dot ${connection.status}`}/>
      {connection.status === 'connecting' || connection.status === 'authenticating' ? '正在建立安全连接…' : connection.error || (connection.kind === 'local' ? '本地 Shell 已退出。可通过工具栏重新打开。' : '连接已断开。可通过工具栏重新连接。')}
    </div>}
  </div>;
}
export function TerminalWorkspace({ connections, activeId, splitId, settings, api, onInput, searchOpen, setSearchOpen, focusId, setFocusId, visible, onTabContextMenu }: { connections: ConnectionInfo[]; activeId?: string; splitId?: string; settings: Settings; api: WinshawAPI; onInput: (id: string, data: string) => void; searchOpen: boolean; setSearchOpen: (open: boolean) => void; focusId?: string; setFocusId: (id: string) => void; visible: boolean; onTabContextMenu?: (connection: ConnectionInfo, x: number, y: number, trigger: HTMLElement) => void }) {
  const [query, setQuery] = useState(''); const [found, setFound] = useState(true); const [caseSensitive, setCaseSensitive] = useState(false);
  const search = (backward = false) => { const addon = registry.get(focusId || activeId || '')?.search; setFound(!query || !!(backward ? addon?.findPrevious(query, { caseSensitive }) : addon?.findNext(query, { caseSensitive }))); };
  useEffect(() => { if (!searchOpen) for (const item of registry.values()) item.search?.clearDecorations(); }, [searchOpen]);
  return <div className={`terminal-workspace ${splitId ? 'is-split' : ''}`} style={{ display: visible ? undefined : 'none' }}>
    {searchOpen && <div className="terminal-search"><Search size={15}/><input autoFocus placeholder="查找终端内容" value={query} onChange={event => { setQuery(event.target.value); setFound(true); }} onKeyDown={event => { if (event.key === 'Enter') search(event.shiftKey); if (event.key === 'Escape') setSearchOpen(false); }}/><label className="case-check"><input type="checkbox" checked={caseSensitive} onChange={event => setCaseSensitive(event.target.checked)}/>Aa</label>{!found && <small>无匹配</small>}<IconButton label="上一个" onClick={() => search(true)}><ArrowUp size={15}/></IconButton><IconButton label="下一个" onClick={() => search()}><ArrowDown size={15}/></IconButton><IconButton label="关闭搜索" onClick={() => setSearchOpen(false)}><X size={15}/></IconButton></div>}
    {[...connections].sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId)).map(connection => <TerminalSurface key={connection.id} connection={connection} settings={settings} visible={connection.id === activeId || connection.id === splitId} api={api} onInput={onInput} onSearch={() => setSearchOpen(true)} focused={(focusId || activeId) === connection.id} onFocus={() => setFocusId(connection.id)} onTabContextMenu={onTabContextMenu}/>)}
  </div>;
}
export function BroadcastPanel({ commandDraft, onDraftConsumed, connections, targets, setTargets, snippets, api, onClose, onError }: { commandDraft?: { command: string; revision: number }; onDraftConsumed: (draft: { command: string; revision: number }) => void; connections: ConnectionInfo[]; targets: string[]; setTargets: (ids: string[]) => void; snippets: Snippet[]; api: WinshawAPI; onClose: () => void; onError: (text: string) => void }) {
  const [command, setCommand] = useState(commandDraft?.command || ''); const [newline, setNewline] = useState(true); const [edit, setEdit] = useState<Snippet | null>(null); const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  useEffect(() => { if (commandDraft) { setCommand(commandDraft.command); onDraftConsumed(commandDraft); } }, [commandDraft, onDraftConsumed]);
  const ready = connections.filter(connection => connection.status === 'ready');
  const save = async () => { if (!edit?.name.trim() || !edit.command.trim()) { setError('片段名称与命令不能为空。'); return; } setSaving(true); try { await api.saveSnippets([...snippets.filter(item => item.id !== edit.id), edit]); setEdit(null); setError(''); } catch (reason) { setError(errorText(reason)); } finally { setSaving(false); } };
  const remove = async (id: string) => { try { await api.saveSnippets(snippets.filter(item => item.id !== id)); } catch (reason) { onError(errorText(reason)); } };
  return <div className="broadcast-panel"><header><Radio size={16}/><strong>组合输入 / 广播</strong><span className="broadcast-count">{targets.length} 个已选目标</span><div className="spacer"/><IconButton label="关闭组合输入" onClick={onClose}><X size={15}/></IconButton></header><div className="compose-layout"><div className="broadcast-targets"><div className="eyebrow">显式选择发送目标</div>{ready.length ? ready.map(connection => <label className="check target-check" key={connection.id}><input type="checkbox" checked={targets.includes(connection.id)} onChange={event => setTargets(event.target.checked ? [...targets, connection.id] : targets.filter(id => id !== connection.id))}/><span>{connection.name}<small>{connection.host}</small></span></label>) : <p className="muted small">连接服务器后选择目标。</p>}</div><div className="compose-main"><textarea aria-label="多行组合命令" value={command} onChange={event => setCommand(event.target.value)} placeholder="在这里编辑命令，确认目标后发送…" spellCheck={false}/><div className="compose-actions"><label className="check"><input type="checkbox" checked={newline} onChange={event => setNewline(event.target.checked)}/>末尾发送回车</label><div className="spacer"/><Button tone="primary" disabled={!command || !targets.length} onClick={() => { for (const id of targets) if (ready.some(item => item.id === id)) api.terminalWrite(id, command.replace(/\r?\n/g, '\r') + (newline ? '\r' : '')); }}><Send size={13}/>发送到 {targets.length} 个终端</Button></div></div><div className="snippet-list"><div className="section-label"><Code2 size={14}/>命令片段<IconButton label="新增片段" onClick={() => setEdit({ id: uid(), name: '', command: '' })}><Plus size={14}/></IconButton></div>{snippets.length ? snippets.map(item => <div className="snippet-row" key={item.id}><button onClick={() => setCommand(item.command)} title={item.command}>{item.name}</button><IconButton label={`编辑 ${item.name}`} onClick={() => setEdit(item)}><Save size={12}/></IconButton><IconButton label={`删除 ${item.name}`} onClick={() => void remove(item.id)}><Trash2 size={12}/></IconButton></div>) : <p className="muted small">保存常用命令，点击载入编辑区。</p>}</div></div>{edit && <Modal title="命令片段" onClose={() => { if (!saving) setEdit(null); }}><div className="modal-body"><Field label="名称"><input value={edit.name} onChange={event => setEdit({ ...edit, name: event.target.value })}/></Field><Field label="命令"><textarea rows={7} spellCheck={false} value={edit.command} onChange={event => setEdit({ ...edit, command: event.target.value })}/></Field><ErrorMessage error={error}/></div><footer className="modal-footer"><Button onClick={() => setEdit(null)}>取消</Button><Button tone="primary" disabled={saving} onClick={() => void save()}>保存片段</Button></footer></Modal>}</div>;
}
export function SplitDialog({ connections, activeId, onSelect, onClose }: { connections: ConnectionInfo[]; activeId?: string; onSelect: (id: string) => void; onClose: () => void }) { return <Modal title="选择右侧终端" onClose={onClose}><div className="modal-body"><p className="muted">在右侧显示另一个已打开的连接。</p>{connections.filter(item => item.id !== activeId).map(connection => <button className="split-option" key={connection.id} onClick={() => onSelect(connection.id)}><Columns2 size={18}/><span><strong>{connection.name}</strong><small>{connection.username}@{connection.host}</small></span><span className={`status-dot ${connection.status}`}/></button>)}{connections.filter(item => item.id !== activeId).length === 0 && <p className="empty-note">请先打开第二个 SSH 连接。</p>}</div></Modal>; }
