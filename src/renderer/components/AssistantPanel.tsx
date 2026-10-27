import { useEffect, useRef, useState } from 'react';
import { Copy, Settings2, Sparkles, X } from 'lucide-react';
import type { AIConfig, AIMode, AIProvider, AISaveConfig } from '../../shared/ai';
import type { ConnectionInfo, WinshawAPI } from '../../shared/types';
import { canDraftAIBlock, parseAIResponse } from '../ai-response';
import { Button, ErrorMessage, Field, IconButton, Modal, Spinner, errorText, uid } from './ui';

interface AssistantPanelProps {
  api: WinshawAPI;
  open: boolean;
  connection?: ConnectionInfo;
  contextSnapshot: (source: 'selection' | 'recent') => string;
  onDraft: (command: string, connectionId: string) => void;
  onClose: () => void;
}

const defaults: Record<AIProvider, string> = { compatible: 'https://api.openai.com/v1', ollama: 'http://127.0.0.1:11434/v1' };
const modes: { mode: AIMode; label: string; placeholder: string }[] = [
  { mode: 'command', label: '生成命令', placeholder: '描述你想完成的操作…' },
  { mode: 'error', label: '解释报错', placeholder: '粘贴报错，或附加终端选区…' },
  { mode: 'logs', label: '分析日志', placeholder: '描述需要检查的日志与问题…' },
];

function ModelSettings({ api, config, onSaved, onClose }: { api: WinshawAPI; config: AIConfig; onSaved: (config: AIConfig) => void; onClose: () => void }) {
  const [provider, setProvider] = useState(config.provider);
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [model, setModel] = useState(config.model);
  const [apiKey, setApiKey] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const changeProvider = (next: AIProvider) => {
    if (!baseUrl.trim() || baseUrl === defaults[provider]) setBaseUrl(defaults[next]);
    setProvider(next);
    setApiKey('');
  };
  const save = async () => {
    if (saving) return;
    setError('');
    if (!model.trim()) { setError('请填写模型名称。'); return; }
    if (!baseUrl.trim()) { setError('请填写 API 地址。'); return; }
    try {
      const url = new URL(baseUrl.trim());
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (!(url.protocol === 'https:' || url.protocol === 'http:' && loopback) || url.username || url.password || url.search || url.hash) throw new Error();
    } catch { setError('地址需使用 HTTPS；本机 localhost、127.0.0.1 或 [::1] 可使用 HTTP。请移除用户名、密码、查询参数与片段。'); return; }
    if (config.hasApiKey && (provider !== config.provider || baseUrl.trim().replace(/\/+$/, '') !== config.baseUrl.replace(/\/+$/, '')) && !clearApiKey && !(provider === 'compatible' && apiKey.trim())) {
      setError('更换提供方或地址时，请填写新 API Key，或勾选移除已保存的 API Key。'); return;
    }
    setSaving(true);
    const next: AISaveConfig = { provider, baseUrl: baseUrl.trim(), model: model.trim(), clearApiKey };
    if (provider === 'compatible' && apiKey.trim() && !clearApiKey) next.apiKey = apiKey.trim();
    try {
      const saved = await api.saveAIConfig(next);
      if (mounted.current) { setApiKey(''); onSaved(saved); }
    } catch (reason) { if (mounted.current) setError(errorText(reason)); }
    finally { if (mounted.current) setSaving(false); }
  };
  return <Modal title="模型设置" onClose={() => { if (!saving) onClose(); }}>
    <form className="assistant-settings" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="modal-body">
        <Field label="模型来源"><select aria-label="模型来源" value={provider} disabled={saving} onChange={event => changeProvider(event.target.value as AIProvider)}><option value="compatible">OpenAI 兼容 API</option><option value="ollama">Ollama（本地）</option></select></Field>
        <Field label="服务地址" hint="填写服务商提供的基础地址；请求会追加 /chat/completions。"><input aria-label="服务地址" value={baseUrl} disabled={saving} onChange={event => setBaseUrl(event.target.value)} placeholder={defaults[provider]} autoComplete="off"/></Field>
        <Field label="模型名称" hint={provider === 'ollama' ? '填写本机已安装的模型名称；此处不会下载或启动模型。' : '填写服务商支持的模型 ID。'}><input aria-label="模型名称" value={model} disabled={saving} onChange={event => setModel(event.target.value)} autoComplete="off"/></Field>
        {provider === 'compatible' && <Field label="API Key" hint={config.hasApiKey ? '已保存 API Key；留空保留，填写则替换。' : '可选；服务商要求认证时填写。'}><input aria-label="API Key" type="password" value={apiKey} disabled={saving || clearApiKey} onChange={event => setApiKey(event.target.value)} autoComplete="new-password"/></Field>}
        {provider === 'ollama' && <p className="muted">Ollama 请求不发送 API Key。</p>}
        {config.hasApiKey && <label className="checkbox-row"><input type="checkbox" checked={clearApiKey} disabled={saving} onChange={event => { setClearApiKey(event.target.checked); setApiKey(''); }}/>移除已保存的 API Key</label>}
        <ErrorMessage error={error}/>
      </div>
      <footer className="modal-footer"><Button onClick={onClose} disabled={saving}>取消</Button><Button type="submit" tone="primary" disabled={saving}>{saving ? '保存中…' : '保存配置'}</Button></footer>
    </form>
  </Modal>;
}

interface RequestTarget { id: string; key: string; connectionId?: string }
interface Answer { text: string; prompt: string; key: string; connectionId?: string }

export function AssistantPanel({ api, open, connection, contextSnapshot, onDraft, onClose }: AssistantPanelProps) {
  const [config, setConfig] = useState<AIConfig>();
  const [configError, setConfigError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mode, setMode] = useState<AIMode>('command');
  const [prompt, setPrompt] = useState('');
  const [context, setContext] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Answer>();
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const active = useRef<RequestTarget | null>(null);
  const key = `${connection?.id ?? ''}:${connection?.status ?? ''}`;
  const current = useRef({ open, key, connection });
  current.current = { open, key, connection };

  useEffect(() => {
    let live = true;
    api.aiConfig().then(value => { if (live) { setConfig(value); setConfigError(''); } }).catch(reason => { if (live) setConfigError(errorText(reason)); });
    return () => { live = false; };
  }, [api]);

  const stop = () => {
    const pending = active.current;
    active.current = null;
    setBusy(false);
    if (pending) void api.cancelAI(pending.id).catch(() => {});
  };
  const clear = () => { stop(); setAnswer(undefined); setQuestion(''); setContext(null); setPrompt(''); setError(''); setNotice(''); };

  useEffect(() => {
    clear();
    if (!open) setSettingsOpen(false);
  }, [open, key]);
  useEffect(() => () => {
    const pending = active.current;
    active.current = null;
    if (pending) void api.cancelAI(pending.id).catch(() => {});
  }, [api]);

  const ask = async () => {
    if (!current.current.open || active.current || !config?.model.trim() || !prompt.trim()) return;
    const request: RequestTarget = { id: uid(), key: current.current.key, connectionId: current.current.connection?.id };
    active.current = request;
    const sentPrompt = prompt.trim();
    setBusy(true); setAnswer(undefined); setQuestion(sentPrompt); setError(''); setNotice('');
    const valid = () => active.current?.id === request.id && current.current.open && current.current.key === request.key;
    try {
      const reply = await api.askAI({ id: request.id, mode, prompt: sentPrompt, ...(context !== null && context.length ? { context } : {}) });
      if (!valid()) return;
      if (reply.id !== request.id || !reply.text.trim()) throw new Error('模型返回了无效或空回答，请重试。');
      setAnswer({ text: reply.text, prompt: sentPrompt, key: request.key, connectionId: request.connectionId });
    } catch (reason) { if (valid()) setError(errorText(reason)); }
    finally { if (valid()) { active.current = null; setBusy(false); } }
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setNotice('已复制。'); }
    catch { setError('复制失败，请选择文本后复制。'); }
  };
  const attach = (source: 'selection' | 'recent') => {
    try {
      const snapshot = contextSnapshot(source).slice(-12000);
      setContext(snapshot);
      setNotice(snapshot ? '仅发送下方可编辑的上下文。' : source === 'selection' ? '当前终端没有选区。' : '当前终端没有可用输出。');
    } catch (reason) { setError(errorText(reason)); }
  };
  const draftAllowed = !!answer?.connectionId && answer.key === key && connection?.id === answer.connectionId && connection.status === 'ready' && open;
  const handoff = (command: string) => {
    const target = current.current;
    if (!answer?.connectionId || !target.open || answer.key !== target.key || target.connection?.id !== answer.connectionId || target.connection.status !== 'ready') return;
    onDraft(command, answer.connectionId);
    setNotice('已放入命令草稿，请检查后选择目标并发送。');
  };
  const visibleAnswer = answer?.key === key ? answer : undefined;
  const configured = !!config?.model.trim();

  return <aside className="assistant-panel" aria-label="AI 助手" hidden={!open}>
    <header className="assistant-header"><Sparkles size={17}/><strong>AI 助手</strong><IconButton label="模型设置" onClick={() => setSettingsOpen(true)} disabled={!config}><Settings2 size={17}/></IconButton><IconButton label="关闭 AI 助手" onClick={() => { clear(); onClose(); }}><X size={17}/></IconButton></header>
    <div className="assistant-target"><strong>{connection?.name || '未连接会话'}</strong><small>{connection ? `${connection.username}@${connection.host}${connection.status === 'ready' ? '' : ' · 未连接'}` : '可提问和复制；连接后可放入草稿。'}</small></div>
    <div className="assistant-modes" role="group" aria-label="助手模式">{modes.map(item => <button key={item.mode} type="button" aria-pressed={mode === item.mode} className={mode === item.mode ? 'active' : ''} disabled={busy} onClick={() => setMode(item.mode)}>{item.label}</button>)}</div>
    <div className="assistant-conversation" aria-busy={busy}>
      <ErrorMessage error={configError}/>
      {!configured && <div className="assistant-empty"><Sparkles size={24}/><strong>连接你的模型</strong><p>配置兼容 API 或本地 Ollama 后，即可生成命令、解释报错和分析日志。</p><Button onClick={() => setSettingsOpen(true)} disabled={!config}>配置模型</Button></div>}
      {configured && !question && <div className="assistant-empty"><p>描述问题开始提问。终端内容仅在你主动附加后发送。</p></div>}
      {question && <div className="assistant-question"><strong>你的问题</strong><p>{question}</p></div>}
      {busy && <div className="assistant-answer" role="status"><Spinner/>正在等待模型回答…</div>}
      {visibleAnswer && <div className="assistant-answer"><strong>回答</strong>{parseAIResponse(visibleAnswer.text).map((block, index) => block.kind === 'text' ? <p key={index} style={{ whiteSpace: 'pre-wrap' }}>{block.text}</p> : <div className="assistant-code" key={index}><small>{block.language || '代码'}</small><pre><code>{block.text}</code></pre><div className="assistant-code-actions"><Button onClick={() => void copy(block.text)}><Copy size={13}/>复制代码</Button>{canDraftAIBlock(block) && <Button disabled={!draftAllowed} onClick={() => handoff(block.text)}>放入草稿</Button>}</div></div>)}<div className="assistant-actions"><Button onClick={() => void copy(visibleAnswer.text)}>复制回答</Button></div></div>}
      <ErrorMessage error={error}/>
      {error && configured && <Button onClick={() => void ask()} disabled={busy || !prompt.trim()}>重试</Button>}
      {notice && <p className="muted" role="status">{notice}</p>}
    </div>
    <form className="assistant-compose" onSubmit={event => { event.preventDefault(); void ask(); }}>
      <section className="assistant-context" aria-label="问题上下文"><div className="assistant-actions"><Button disabled={busy || connection?.status !== 'ready'} onClick={() => attach('selection')}>附加终端选区</Button><Button disabled={busy || connection?.status !== 'ready'} onClick={() => attach('recent')}>附加最近输出</Button></div>{context === null ? <small className="muted">未附加终端内容</small> : <div className="assistant-context-preview"><Field label="附加上下文"><textarea value={context} maxLength={12000} disabled={busy} rows={5} onChange={event => setContext(event.target.value)}/></Field><div className="assistant-actions"><small>{context.length} / 12000</small><Button disabled={busy} onClick={() => setContext(null)}>移除上下文</Button></div></div>}</section>
      <Field label="向 AI 提问"><textarea value={prompt} maxLength={4000} rows={3} disabled={busy} placeholder={modes.find(item => item.mode === mode)?.placeholder} onChange={event => setPrompt(event.target.value)}/></Field>
      <div className="assistant-actions"><small className="muted">{prompt.length} / 4000</small><Button onClick={clear}>清空</Button>{busy ? <Button key="cancel" onClick={() => { stop(); setNotice('已取消请求。'); }}>取消生成</Button> : <Button key="send" type="submit" tone="primary" disabled={!configured || !prompt.trim()}>发送给 AI</Button>}</div>
      <div className="assistant-provider"><small>{config ? `${config.provider === 'ollama' ? 'Ollama' : '兼容 API'}${config.model ? ` · ${config.model}` : ' · 未配置模型'}` : '正在读取模型配置…'}</small></div>
    </form>
    {settingsOpen && open && config && <ModelSettings api={api} config={config} onSaved={value => { stop(); setAnswer(undefined); setQuestion(''); setConfig(value); setSettingsOpen(false); setNotice('模型配置已保存。'); }} onClose={() => setSettingsOpen(false)}/>}
  </aside>;
}
