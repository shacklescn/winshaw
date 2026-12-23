import { useEffect, useRef, useState } from 'react';
import { Download, Upload, FolderOpen, LockKeyhole, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { WebPrompt } from '../../shared/types';
import type { WebBridgeControl } from '../web-api';
import { Button, ErrorMessage, Field, Modal, Spinner, errorText } from './ui';

/** Browser-only auth gate and interactive dialogs for host-key trust, SSH auth and directory picking. */
export function WebShell({ control, renderApp }: { control: WebBridgeControl; renderApp: (onLogout?: () => void) => React.ReactNode }) {
  const [status, setStatus] = useState<'checking' | 'login' | 'ready'>('checking');
  const [authRequired, setAuthRequired] = useState(false);
  const [checkError, setCheckError] = useState('');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [prompts, setPrompts] = useState<WebPrompt[]>([]);
  const [answers, setAnswers] = useState<string[]>([]);
  const [dirDialog, setDirDialog] = useState<{ value: string; resolve: (value: string | null) => void } | null>(null);

  const checkAuth = async () => {
    setCheckError('');
    try {
      const result = await control.authStatus();
      setAuthRequired(result.required);
      if (result.required && !result.authenticated) {
        control.disconnectSocket();
        setStatus('login');
      } else {
        control.connectSocket();
        setStatus('ready');
      }
    } catch (reason) {
      setCheckError(errorText(reason));
    }
  };

  useEffect(() => {
    void checkAuth();
    const offPrompt = control.onPrompt(next => setPrompts(next));
    const offAuth = control.onAuthRequired(() => {
      control.disconnectSocket();
      setStatus('login');
    });
    control.setDirectoryPicker(() => new Promise<string | null>(resolve => {
      setDirDialog({ value: '/', resolve });
    }));
    return () => { offPrompt(); offAuth(); };
  }, [control]);

  const currentPrompt = prompts[0];
  useEffect(() => {
    if (currentPrompt?.kind === 'auth') setAnswers(currentPrompt.prompt.prompts.map(() => ''));
  }, [currentPrompt?.id]);

  const submitLogin = async () => {
    if (loginBusy || !password) return;
    setLoginBusy(true); setLoginError('');
    try {
      await control.login(password);
      setPassword('');
      control.connectSocket();
      setStatus('ready');
    } catch (reason) {
      setLoginError(errorText(reason));
    } finally {
      setLoginBusy(false);
    }
  };

  if (status === 'checking') {
    return <div className="boot-screen">
      <strong>winshaw</strong>
      {checkError ? <><ErrorMessage error={checkError}/><Button onClick={() => void checkAuth()}>重试</Button></> : <><Spinner/><span>正在连接服务…</span></>}
    </div>;
  }

  if (status === 'login') {
    return <div className="web-login-screen">
      <form className="web-login-card" onSubmit={event => { event.preventDefault(); void submitLogin(); }}>
        <div className="web-login-head">
          <span className="intro-icon"><LockKeyhole size={20}/></span>
          <div>
            <h1>winshaw</h1>
            <p>请输入访问密码以打开 SSH 与 SFTP 工作区</p>
          </div>
        </div>
        <Field label="访问密码">
          <input type="password" value={password} onChange={event => setPassword(event.target.value)} autoFocus autoComplete="current-password" placeholder="输入 WINSHAW_PASSWORD"/>
        </Field>
        <ErrorMessage error={loginError}/>
        <div className="web-login-actions">
          <Button tone="primary" type="submit" disabled={loginBusy || !password}>{loginBusy && <Spinner/>}进入工作区</Button>
        </div>
      </form>
    </div>;
  }

  return <>
    {renderApp(authRequired ? () => void control.logout() : undefined)}
    {currentPrompt?.kind === 'host-key' && <Modal title={currentPrompt.title} onClose={() => control.respondPrompt(currentPrompt.id, 0)}>
      <div className="modal-body">
        <div className={`web-prompt-banner ${currentPrompt.danger ? 'danger' : ''}`}>
          {currentPrompt.danger ? <ShieldAlert size={22}/> : <ShieldCheck size={22}/>}
          <strong>{currentPrompt.message}</strong>
        </div>
        <pre className="web-prompt-detail">{currentPrompt.detail}</pre>
      </div>
      <footer className="modal-footer">
        <Button onClick={() => control.respondPrompt(currentPrompt.id, 0)}>{currentPrompt.buttons[0] || '取消'}</Button>
        <Button tone={currentPrompt.danger ? 'danger' : 'primary'} onClick={() => control.respondPrompt(currentPrompt.id, 1)}>{currentPrompt.buttons[1] || '信任并连接'}</Button>
      </footer>
    </Modal>}
    {currentPrompt?.kind === 'auth' && <Modal title={currentPrompt.prompt.name || '服务器身份认证'} onClose={() => control.respondPrompt(currentPrompt.id, null)}>
      <form onSubmit={event => { event.preventDefault(); control.respondPrompt(currentPrompt.id, answers); }}>
        <div className="modal-body">
          {currentPrompt.prompt.instructions && <p className="muted web-prompt-instructions">{currentPrompt.prompt.instructions}</p>}
          {currentPrompt.prompt.prompts.map((item, index) => <Field key={index} label={item.prompt || `提示 ${index + 1}`}>
            <input type={item.echo ? 'text' : 'password'} value={answers[index] ?? ''} onChange={event => setAnswers(current => current.map((v, i) => i === index ? event.target.value : v))} autoFocus={index === 0} autoComplete="off" spellCheck={false}/>
          </Field>)}
        </div>
        <footer className="modal-footer">
          <Button onClick={() => control.respondPrompt(currentPrompt.id, null)}>取消</Button>
          <Button tone="primary" type="submit">继续</Button>
        </footer>
      </form>
    </Modal>}
    {(currentPrompt?.kind === 'zmodem-upload' || currentPrompt?.kind === 'zmodem-download') &&
      <TransferPrompt key={currentPrompt.id} prompt={currentPrompt} control={control}/>}
    {dirDialog && <Modal title="选择容器本地目录" onClose={() => { dirDialog.resolve(null); setDirDialog(null); }}>
      <form onSubmit={event => { event.preventDefault(); const value = dirDialog.value.trim(); dirDialog.resolve(value || null); setDirDialog(null); }}>
        <div className="modal-body">
          <div className="form-intro"><span className="intro-icon"><FolderOpen size={20}/></span><div><strong>容器本地路径</strong><p>输入容器内的绝对目录路径，例如 /data/workspace。</p></div></div>
          <Field label="目录路径">
            <input value={dirDialog.value} onChange={event => setDirDialog(current => current ? { ...current, value: event.target.value } : null)} autoFocus spellCheck={false}/>
          </Field>
        </div>
        <footer className="modal-footer">
          <Button onClick={() => { dirDialog.resolve(null); setDirDialog(null); }}>取消</Button>
          <Button tone="primary" type="submit">打开目录</Button>
        </footer>
      </form>
    </Modal>}
  </>;
}

type TransferRequest = Extract<WebPrompt, { kind: 'zmodem-upload' | 'zmodem-download' }>;

function TransferPrompt({ prompt, control }: { prompt: TransferRequest; control: WebBridgeControl }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const picking = useRef<AbortController | null>(null);
  useEffect(() => () => picking.current?.abort(), []);
  const cancel = () => control.respondPrompt(prompt.id, null);
  const upload = async () => {
    const controller = new AbortController();
    picking.current = controller;
    setBusy(true);
    setError('');
    try {
      const handles = await control.pickZmodemFiles(prompt.id, controller.signal);
      if (!controller.signal.aborted) control.respondPrompt(prompt.id, handles.length ? handles : null);
    } catch (reason) {
      if (!controller.signal.aborted) { setError(errorText(reason)); setBusy(false); }
    }
  };
  const receiving = prompt.kind === 'zmodem-download';
  return <Modal title={receiving ? 'sz · 下载文件' : 'rz · 上传文件'} onClose={cancel}>
    <div className="modal-body">
      <div className="form-intro">
        <span className="intro-icon">{receiving ? <Download size={20}/> : <Upload size={20}/>}</span>
        <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <strong>{receiving ? prompt.name : prompt.session}</strong>
          <p>{receiving ? prompt.session + ' · ' + prompt.size.toLocaleString() + ' 字节' : '可选择多个文件上传到当前终端目录，每个文件最多 512 MiB。'}</p>
        </div>
      </div>
      <ErrorMessage error={error}/>
    </div>
    <footer className="modal-footer">
      <Button onClick={cancel}>取消</Button>
      {receiving
        ? <a className="button primary" download={prompt.name} href={'/api/zmodem/download?id=' + encodeURIComponent(prompt.id)}>下载文件</a>
        : <Button tone="primary" disabled={busy} onClick={() => void upload()}>{busy ? <><Spinner/>正在准备文件…</> : '选择文件'}</Button>}
    </footer>
  </Modal>;
}
