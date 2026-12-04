import { useCallback, useEffect, useRef, useState } from 'react';
import { FolderOpen, KeyRound, Plus, Trash2, ShieldCheck, ChevronDown } from 'lucide-react';
import type { Credentials, Session, WinshawAPI } from '../../shared/types';
import type { SavedSSHKey } from '../../shared/ssh-keys';
import { Button, ErrorMessage, Field, IconButton, Modal, Spinner, errorText, uid } from './ui';
import { GroupPicker } from './GroupPicker';
import { KeyManager } from './KeyManager';

export function SessionForm({ initial, prefill, sessions, groups = [], api, onClose, onSaved }: { initial?: Session; prefill?: Partial<Session>; sessions: Session[]; groups?: string[]; api: WinshawAPI; onClose: () => void; onSaved: (session: Session, connect: boolean) => void }) {
  const [session, setSession] = useState<Session>(() => initial ? structuredClone(initial) : { id: uid(), name: '', group: '我的服务器', host: '', port: 22, username: '', auth: 'password', favorite: false, color: '#72d9bb', tags: [], keepalive: 30, remotePath: '.', tunnels: [], ...prefill });
  const [secret, setSecret] = useState('');
  const [remember, setRemember] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [keySource, setKeySource] = useState<'file' | 'saved'>(initial?.savedKeyId || prefill?.savedKeyId ? 'saved' : 'file');
  const [savedKeys, setSavedKeys] = useState<SavedSSHKey[]>([]); const [keysLoading, setKeysLoading] = useState(false); const [keysError, setKeysError] = useState(''); const [keyManagerOpen, setKeyManagerOpen] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const reloadKeys = useCallback(async () => {
    setKeysLoading(true); setKeysError('');
    try { const keys = await api.listSSHKeys(); if (mounted.current) setSavedKeys(keys); }
    catch (reason) { if (mounted.current) setKeysError(errorText(reason)); }
    finally { if (mounted.current) setKeysLoading(false); }
  }, [api]);
  useEffect(() => { if (session.auth === 'key' && keySource === 'saved') void reloadKeys(); }, [session.auth, keySource, reloadKeys]);
  const savedKeyMode = session.auth === 'key' && keySource === 'saved';
  const selectedKey = savedKeys.find(key => key.id === session.savedKeyId);
  const groupNames = [...new Set([...groups, ...sessions.map(item => item.group), initial?.group || '', prefill?.group || '', '我的服务器'].filter(Boolean))];
  const patch = (value: Partial<Session>) => setSession(current => ({ ...current, ...value }));
  const save = async (connect: boolean) => {
    const privateKeyPath = session.privateKeyPath?.trim();
    const group = session.group.trim();
    if (!session.name.trim() || !session.host.trim() || !session.username.trim()) { setError('请填写会话名称、主机地址和用户名。'); return; }
    if (group.length > 120 || /[\x00-\x1f\x7f]/.test(group)) { setError('分组名称不能超过 120 个字符，且不能包含控制字符。'); return; }
    if (!Number.isInteger(session.port) || session.port < 1 || session.port > 65535) { setError('端口必须在 1–65535 之间。'); return; }
    if (session.auth === 'key' && keySource === 'file' && !privateKeyPath) { setError('请输入或选择私钥文件路径。'); return; }
    if (savedKeyMode && (keysLoading || !selectedKey)) { setError(keysLoading ? '正在读取 Key 列表，请稍后保存。' : '请选择可用的已保存 Key；如果 Key 已移除，请重新导入或改用文件路径。'); return; }
    if (session.tunnels.some(rule => !rule.targetHost.trim() || !Number.isInteger(rule.bindPort) || !Number.isInteger(rule.targetPort) || rule.bindPort < 1 || rule.bindPort > 65535 || rule.targetPort < 1 || rule.targetPort > 65535)) { setError('请检查转发规则的目标主机与端口。'); return; }
    setBusy(true); setError('');
    try {
      const credentials: Credentials | undefined = !savedKeyMode && secret ? { [session.auth === 'key' ? 'passphrase' : 'password']: secret, remember } : undefined;
      const saved = await api.saveSession({ ...session, privateKeyPath: session.auth === 'key' && keySource === 'file' ? privateKeyPath : undefined, savedKeyId: savedKeyMode ? session.savedKeyId : undefined, name: session.name.trim(), host: session.host.trim(), username: session.username.trim(), group, tags: session.tags.map(tag => tag.trim()).filter(Boolean) }, credentials);
      // A one-time credential is reused for the immediate connection without persistence.
      if (connect && credentials) pendingCredentials.set(saved.id, credentials);
      onSaved(saved, connect);
      onClose();
    } catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
  };
  const chooseKey = async () => { try { const paths = await api.pickPath('key'); if (paths[0]) patch({ privateKeyPath: paths[0] }); } catch (reason) { setError(errorText(reason)); } };
  return <><Modal title={initial ? '编辑会话' : '新建 SSH 会话'} onClose={() => { if (!busy) onClose(); }} wide><form onSubmit={event => { event.preventDefault(); void save(false); }}><div className="modal-body session-form">
    <div className="form-intro"><span className="intro-icon"><ShieldCheck size={21}/></span><div><strong>SSH 连接设置</strong><p>首次连接时核对服务器的 SHA256 指纹。</p></div></div>
    <div className="form-grid"><Field label="会话名称"><input required value={session.name} onChange={event => patch({ name: event.target.value })} placeholder="例如：生产环境 · Web"/></Field><GroupPicker value={session.group} groups={groupNames} onChange={group => patch({ group })}/></div>
    <div className="form-grid host-grid"><Field label="主机地址"><input required value={session.host} onChange={event => patch({ host: event.target.value })} placeholder="192.168.1.10 / example.com" autoCapitalize="none" spellCheck={false}/></Field><Field label="端口"><input type="number" min={1} max={65535} required value={session.port} onChange={event => patch({ port: Number(event.target.value) })}/></Field></div>
    <div className="form-grid"><Field label="用户名"><input required value={session.username} onChange={event => patch({ username: event.target.value })} placeholder="root" autoCapitalize="none" spellCheck={false}/></Field><Field label="认证方式"><select value={session.auth} onChange={event => { patch({ auth: event.target.value as Session['auth'], savedKeyId: undefined, privateKeyPath: undefined }); setSecret(''); setRemember(false); }}><option value="password">密码 / 交互认证</option><option value="key">私钥文件</option><option value="agent">SSH Agent</option></select></Field></div>
    {session.auth === 'key' && <Field label="私钥来源"><select value={keySource} onChange={event => { setKeySource(event.target.value as 'file' | 'saved'); patch({ savedKeyId: undefined, privateKeyPath: undefined }); setSecret(''); setRemember(false); setError(''); }}><option value="file">文件路径</option><option value="saved">已保存 Key</option></select></Field>}
    {session.auth === 'key' && keySource === 'file' && <Field label="私钥文件路径" hint="可输入本机绝对路径，例如 /Users/yourname/.ssh/id_ed25519，也可点击右侧按钮浏览。"><div className="input-action"><input aria-label="私钥文件路径" value={session.privateKeyPath || ''} onChange={event => patch({ privateKeyPath: event.target.value })} placeholder="输入绝对路径或浏览选择私钥" autoCapitalize="none" spellCheck={false}/><IconButton label="选择私钥" onClick={() => void chooseKey()}><FolderOpen size={17}/></IconButton></div></Field>}
    {savedKeyMode && <div className="session-saved-key"><div className="session-saved-key-picker"><Field label="已保存的 Key"><select value={session.savedKeyId || ''} disabled={keysLoading} onChange={event => { patch({ savedKeyId: event.target.value || undefined, privateKeyPath: undefined }); setError(''); }}><option value="">{keysLoading ? '正在读取 Key…' : '请选择已保存的 Key'}</option>{session.savedKeyId && !selectedKey && <option value={session.savedKeyId}>此 Key 不可用，请重新选择</option>}{savedKeys.map(key => <option key={key.id} value={key.id}>{key.name} · {key.algorithm} · {key.fingerprint.slice(0, 23)}…</option>)}</select></Field><Button onClick={() => setKeyManagerOpen(true)}><KeyRound size={15}/>管理 Key</Button></div>{selectedKey && <p className="muted small">{selectedKey.encrypted ? selectedKey.hasSavedPassphrase ? '已保存此 Key 的口令，连接时直接使用。' : '此 Key 有口令，连接时会询问。' : '原私钥无需口令，连接时直接使用。'}</p>}{!keysLoading && !savedKeys.length && !keysError && <p className="muted small">还没有保存的 Key，请先打开“管理 Key”导入。</p>}<ErrorMessage error={keysError}/></div>}
    {session.auth !== 'agent' && !savedKeyMode && <><Field label={session.auth === 'key' ? '私钥口令（可选）' : '密码（可选）'} hint={session.hasSavedSecret ? '已存在安全保存的凭据，留空以继续使用。' : '留空将在连接时询问。密码默认不保存。'}><input type="password" value={secret} onChange={event => setSecret(event.target.value)} autoComplete="new-password"/></Field><label className="check"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)}/>安全保存此凭据</label></>}
    <button type="button" className="disclosure" onClick={() => setAdvanced(!advanced)}><ChevronDown size={15} className={advanced ? '' : 'rotate-left'}/> 高级连接设置</button>
    {advanced && <div className="advanced-fields"><div className="form-grid"><Field label="标签（逗号分隔）"><input value={session.tags.join(', ')} onChange={event => patch({ tags: event.target.value.split(',') })} placeholder="production, web"/></Field><Field label="Keepalive（秒）"><input type="number" min={0} max={3600} value={session.keepalive} onChange={event => patch({ keepalive: Number(event.target.value) })}/></Field><Field label="初始远端目录"><input value={session.remotePath} onChange={event => patch({ remotePath: event.target.value })} placeholder="."/></Field><Field label="单级跳板"><select value={session.jumpSessionId || ''} onChange={event => patch({ jumpSessionId: event.target.value || undefined })}><option value="">直接连接</option>{sessions.filter(item => item.id !== session.id && !item.jumpSessionId).map(item => <option key={item.id} value={item.id}>{item.name} · {item.host}</option>)}</select></Field></div><div className="form-grid"><Field label="会话标记颜色"><input type="color" value={session.color} onChange={event => patch({ color: event.target.value })}/></Field><label className="check"><input type="checkbox" checked={session.favorite} onChange={event => patch({ favorite: event.target.checked })}/>加入收藏</label></div><div className="section-label">端口转发 <span>绑定 127.0.0.1</span><Button onClick={() => patch({ tunnels: [...session.tunnels, { id: uid(), kind: 'local', bindPort: 8080, targetHost: '127.0.0.1', targetPort: 80 }] })}><Plus size={13}/>添加</Button></div>{session.tunnels.map(rule => <div className="tunnel-row" key={rule.id}><select aria-label="转发类型" value={rule.kind} onChange={event => patch({ tunnels: session.tunnels.map(item => item.id === rule.id ? { ...item, kind: event.target.value as 'local' | 'remote' } : item) })}><option value="local">本地 L</option><option value="remote">远程 R</option></select><input aria-label="监听端口" type="number" value={rule.bindPort} onChange={event => patch({ tunnels: session.tunnels.map(item => item.id === rule.id ? { ...item, bindPort: Number(event.target.value) } : item) })}/><span>→</span><input aria-label="目标主机" value={rule.targetHost} onChange={event => patch({ tunnels: session.tunnels.map(item => item.id === rule.id ? { ...item, targetHost: event.target.value } : item) })}/><input aria-label="目标端口" type="number" value={rule.targetPort} onChange={event => patch({ tunnels: session.tunnels.map(item => item.id === rule.id ? { ...item, targetPort: Number(event.target.value) } : item) })}/><IconButton label="移除转发" onClick={() => patch({ tunnels: session.tunnels.filter(item => item.id !== rule.id) })}><Trash2 size={14}/></IconButton></div>)}</div>}
    <ErrorMessage error={error}/>
  </div><footer className="modal-footer"><Button onClick={onClose} disabled={busy}>取消</Button><div className="button-row"><Button type="submit" disabled={busy}>保存会话</Button><Button tone="primary" disabled={busy} onClick={() => void save(true)}>{busy ? <Spinner/> : null}保存并连接</Button></div></footer></form></Modal>{keyManagerOpen && <KeyManager api={api} sessions={sessions} onClose={() => { setKeyManagerOpen(false); void reloadKeys(); }}/>}</>;
}
export const pendingCredentials = new Map<string, Credentials>();

export function CredentialsDialog({ session, onClose, onConnect }: { session: Session; onClose: () => void; onConnect: (credentials: Credentials) => void }) {
  const [secret, setSecret] = useState(''); const [remember, setRemember] = useState(false);
  return <Modal title="连接认证" onClose={onClose}><form onSubmit={event => { event.preventDefault(); onConnect({ [session.auth === 'key' ? 'passphrase' : 'password']: secret, remember }); }}><div className="modal-body"><div className="credential-host"><ShieldCheck size={26}/><strong>{session.name}</strong><span>{session.username}@{session.host}:{session.port}</span></div><Field label={session.auth === 'key' ? '私钥口令（没有口令可留空）' : '密码（交互认证可留空）'}><input type="password" value={secret} onChange={event => setSecret(event.target.value)} autoComplete="off" autoFocus/></Field><label className="check"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)}/>安全保存凭据</label><p className="muted small">此连接可能继续请求服务器的交互认证。</p></div><footer className="modal-footer"><Button onClick={onClose}>取消</Button><Button tone="primary" type="submit">连接服务器</Button></footer></form></Modal>;
}
