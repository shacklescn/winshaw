import { useEffect, useRef, useState } from 'react';
import { Download, FolderOpen, KeyRound, Pencil, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import type { Session, WinshawAPI } from '../../shared/types';
import type { SavedSSHKey } from '../../shared/ssh-keys';
import { Button, ErrorMessage, Field, IconButton, Modal, Spinner, baseName, errorText } from './ui';

type View = { kind: 'list' } | { kind: 'import' } | { kind: 'rename' | 'delete'; key: SavedSSHKey };
const validKeyName = (name: string) => !!name.trim() && name.trim().length <= 120 && !/[\x00-\x1f\x7f]/.test(name);

export function KeyManager({ api, sessions, onClose }: { api: WinshawAPI; sessions: Session[]; onClose: () => void }) {
  const [keys, setKeys] = useState<SavedSSHKey[]>([]);
  const [view, setView] = useState<View>({ kind: 'list' });
  const [source, setSource] = useState<'file' | 'text'>('file');
  const [name, setName] = useState(''); const [filePath, setFilePath] = useState(''); const [text, setText] = useState('');
  const [passphrase, setPassphrase] = useState(''); const [remember, setRemember] = useState(false);
  const [loading, setLoading] = useState(true); const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''); const [message, setMessage] = useState('');
  const mounted = useRef(true);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (view.kind === 'import' || view.kind === 'rename') nameInput.current?.focus(); }, [view.kind]);
  const reload = async () => {
    setLoading(true); setError('');
    try { const result = await api.listSSHKeys(); if (mounted.current) setKeys(result); }
    catch (reason) { if (mounted.current) setError(errorText(reason)); }
    finally { if (mounted.current) setLoading(false); }
  };
  useEffect(() => { void reload(); }, [api]);
  const clearImport = () => { setName(''); setFilePath(''); setText(''); setPassphrase(''); setRemember(false); };
  const back = () => { clearImport(); setError(''); setMessage(''); setView({ kind: 'list' }); };
  const importError = (reason: unknown) => {
    const detail = errorText(reason);
    // User-entered secrets must never be repeated by an unexpected RPC error.
    return (text && detail.includes(text)) || (passphrase && detail.includes(passphrase)) ? '导入失败，请检查私钥格式、口令或系统安全存储。' : detail;
  };
  const chooseFile = async () => {
    try { const paths = await api.pickPath('key'); if (paths[0]) { setFilePath(paths[0]); if (!name.trim()) setName(baseName(paths[0]).slice(0, 120)); } }
    catch (reason) { setError(errorText(reason)); }
  };
  const saveImport = async () => {
    if (busy) return;
    if (!validKeyName(name)) { setError('Key 名称不能为空，最多 120 个字符，且不能包含控制字符。'); return; }
    if (source === 'file' && !filePath.trim().startsWith('/')) { setError('请输入或选择私钥文件的本机绝对路径。'); return; }
    if (source === 'text' && (!text.trim() || new TextEncoder().encode(text).byteLength > 1024 * 1024)) { setError('请粘贴不超过 1 MiB 的 OpenSSH 或 PEM 私钥。'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      const saved = await api.importSSHKey({ name: name.trim(), source: source === 'file' ? { kind: 'file', path: filePath.trim() } : { kind: 'text', text }, passphrase: passphrase || undefined, rememberPassphrase: remember });
      if (!mounted.current) return;
      setKeys(current => [...current.filter(key => key.id !== saved.id), saved]); clearImport(); setView({ kind: 'list' }); setMessage('Key 已加密保存，可在 SSH 会话中引用。');
    } catch (reason) { if (mounted.current) setError(importError(reason)); }
    finally { if (mounted.current) setBusy(false); }
  };
  const rename = async () => {
    if (view.kind !== 'rename' || busy) return;
    if (!validKeyName(name)) { setError('Key 名称不能为空，最多 120 个字符，且不能包含控制字符。'); return; }
    setBusy(true); setError('');
    try { const saved = await api.renameSSHKey(view.key.id, name.trim()); if (mounted.current) { setKeys(current => current.map(key => key.id === saved.id ? saved : key)); back(); setMessage('Key 名称已更新，会话引用保持有效。'); } }
    catch (reason) { if (mounted.current) setError(errorText(reason)); }
    finally { if (mounted.current) setBusy(false); }
  };
  const remove = async () => {
    if (view.kind !== 'delete' || busy) return;
    const id = view.key.id;
    if (sessions.some(session => session.savedKeyId === id)) { setError('此 Key 正在被会话引用，请先在对应会话中更换 Key。'); return; }
    setBusy(true); setError('');
    try { await api.deleteSSHKey(id); if (mounted.current) { setKeys(current => current.filter(key => key.id !== id)); back(); setMessage('Key 已删除。'); } }
    catch (reason) { if (mounted.current) setError(errorText(reason)); }
    finally { if (mounted.current) setBusy(false); }
  };
  const exportKey = async (id: string) => {
    setBusy(true); setError(''); setMessage('');
    try { const saved = await api.exportSSHKey(id); if (mounted.current && saved) setMessage('Key 已导出，请妥善保管私钥文件。'); }
    catch (reason) { if (mounted.current) setError(errorText(reason)); }
    finally { if (mounted.current) setBusy(false); }
  };
  const usedBy = view.kind === 'delete' ? sessions.filter(session => session.savedKeyId === view.key.id) : [];
  return <Modal title="SSH Key 管理" onClose={() => { if (!busy) onClose(); }} wide>
    {view.kind === 'list' && <><div className="modal-body ssh-key-manager">
      <div className="ssh-key-intro"><ShieldCheck size={21}/><div><strong>集中保存，一次导入，多会话使用</strong><p>私钥副本加密保存在本机，会话只引用 Key。列表不会展示私钥内容。</p></div></div>
      <div className="ssh-key-toolbar"><span>{keys.length} 个已保存的 Key</span><div className="spacer"/><IconButton label="刷新 Key 列表" disabled={busy || loading} onClick={() => void reload()}><RefreshCw size={15}/></IconButton><Button tone="primary" disabled={busy || loading} onClick={() => { clearImport(); setError(''); setMessage(''); setSource('file'); setView({ kind: 'import' }); }}><Plus size={15}/>导入 Key</Button></div>
      {loading ? <div className="ssh-key-empty"><Spinner/>正在读取 Key 列表…</div> : keys.length ? <div className="ssh-key-list">{keys.map(key => <article className="ssh-key-card" aria-label={key.name} key={key.id}>
        <div className="ssh-key-card-heading"><KeyRound size={19}/><strong title={key.name}>{key.name}</strong><span>{key.algorithm}</span></div><code className="ssh-key-fingerprint">{key.fingerprint}</code>
        <div className="ssh-key-card-meta"><span>{key.encrypted ? '原私钥有口令' : '原私钥无口令'}</span>{key.encrypted && <span>{key.hasSavedPassphrase ? '已保存口令' : '连接时询问口令'}</span>}<span>{sessions.filter(session => session.savedKeyId === key.id).length} 个会话引用</span></div>
        <div className="ssh-key-card-actions"><Button disabled={busy} onClick={() => void exportKey(key.id)}><Download size={14}/>导出</Button><Button disabled={busy} onClick={() => { setName(key.name); setError(''); setMessage(''); setView({ kind: 'rename', key }); }}><Pencil size={14}/>重命名</Button><Button tone="danger-subtle" disabled={busy} onClick={() => { setError(''); setMessage(''); setView({ kind: 'delete', key }); }}><Trash2 size={14}/>删除</Button></div>
      </article>)}</div> : <div className="ssh-key-empty"><KeyRound size={27}/><strong>{error ? 'Key 列表暂不可用' : '还没有保存的 Key'}</strong><span>{error ? '请检查下面的提示，或重新读取 Key 列表。' : '导入本机文件或粘贴私钥，再到会话中选择它。'}</span></div>}
      {message && <p className="ssh-key-message" role="status">{message}</p>}<ErrorMessage error={error}/>
    </div><footer className="modal-footer"><span className="muted small">导出文件保留原有口令保护，不附带已保存的口令。</span><Button disabled={busy} onClick={onClose}>完成</Button></footer></>}
    {view.kind === 'import' && <form key="key-import" onSubmit={event => { event.preventDefault(); void saveImport(); }}><div className="modal-body ssh-key-manager"><h3>导入 SSH 私钥</h3><p className="muted small">支持单个 OpenSSH / PEM 私钥，最大 1 MiB。原文件不会被修改。</p>
      <Field label="Key 名称"><input ref={nameInput} value={name} maxLength={120} onChange={event => setName(event.target.value)} placeholder="例如：生产环境运维 Key" autoComplete="off"/></Field>
      <Field label="导入方式"><select value={source} onChange={event => { setSource(event.target.value as 'file' | 'text'); setFilePath(''); setText(''); setPassphrase(''); setRemember(false); setError(''); }}><option value="file">文件</option><option value="text">粘贴私钥</option></select></Field>
      {source === 'file' ? <Field label="私钥文件路径"><div className="input-action"><input aria-label="私钥文件路径" value={filePath} onChange={event => setFilePath(event.target.value)} placeholder="本机绝对路径" autoComplete="off" spellCheck={false}/><IconButton label="选择导入的私钥" onClick={() => void chooseFile()}><FolderOpen size={16}/></IconButton></div></Field> : <Field label="私钥内容"><textarea value={text} maxLength={1024 * 1024} rows={7} onChange={event => setText(event.target.value)} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" autoComplete="off" spellCheck={false}/></Field>}
      <Field label="私钥口令（可选）" hint="导入有口令的私钥时需填写以验证。只有勾选下面选项才会保存口令。"><input type="password" value={passphrase} maxLength={65536} onChange={event => setPassphrase(event.target.value)} autoComplete="new-password"/></Field><label className="check"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)}/>保存此 Key 的口令</label><ErrorMessage error={error}/>
    </div><footer className="modal-footer"><Button disabled={busy} onClick={back}>返回列表</Button><Button tone="primary" type="submit" disabled={busy}>{busy && <Spinner/>}保存 Key</Button></footer></form>}
    {view.kind === 'rename' && <form key="key-rename" onSubmit={event => { event.preventDefault(); void rename(); }}><div className="modal-body ssh-key-manager"><h3>重命名 Key</h3><Field label="Key 名称"><input ref={nameInput} value={name} maxLength={120} onChange={event => setName(event.target.value)} autoComplete="off"/></Field><p className="muted small">只更改显示名称，已有会话无需重新选择。</p><ErrorMessage error={error}/></div><footer className="modal-footer"><Button disabled={busy} onClick={back}>返回列表</Button><Button tone="primary" type="submit" disabled={busy}>{busy && <Spinner/>}保存名称</Button></footer></form>}
    {view.kind === 'delete' && <><div className="modal-body ssh-key-manager"><h3>删除 Key？</h3><p>「{view.key.name}」</p>{usedBy.length ? <><p className="muted">此 Key 正在被以下会话引用，请先在会话设置中更换 Key：</p><ul className="ssh-key-usage">{usedBy.map(session => <li key={session.id}>{session.name}</li>)}</ul></> : <p className="muted">将移除本机保存的私钥副本和口令。原始文件不会被删除。</p>}<ErrorMessage error={error}/></div><footer className="modal-footer"><Button disabled={busy} onClick={back}>返回列表</Button><Button tone="danger" disabled={busy || usedBy.length > 0} onClick={() => void remove()}>{busy && <Spinner/>}删除 Key</Button></footer></>}
  </Modal>;
}
