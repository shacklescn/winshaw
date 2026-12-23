import { uid } from './uid';
import type { AppEvent, WebPrompt, WinshawAPI } from '../shared/types';

export interface WebBridgeControl {
  connectSocket(): void;
  disconnectSocket(): void;
  respondPrompt(id: string, value: unknown): void;
  pickZmodemFiles(id: string, signal: AbortSignal): Promise<string[]>;
  onPrompt(listener: (prompts: WebPrompt[]) => void): () => void;
  onAuthRequired(listener: () => void): () => void;
  setDirectoryPicker(picker: () => Promise<string | null>): void;
  authStatus(): Promise<{ required: boolean; authenticated: boolean }>;
  login(password: string): Promise<void>;
  logout(): Promise<void>;
}

function triggerDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function pickBrowserFiles(options: { accept?: string; multiple?: boolean; directory?: boolean }): Promise<File[]> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.style.display = 'none';
    if (options.accept) input.accept = options.accept;
    if (options.multiple) input.multiple = true;
    if (options.directory) {
      input.multiple = true;
      input.setAttribute('webkitdirectory', '');
      input.setAttribute('directory', '');
    }
    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('focus', onFocus);
      input.remove();
      resolve(files);
    };
    const onFocus = () => setTimeout(() => finish([]), 400);
    input.addEventListener('change', () => finish(input.files ? [...input.files] : []));
    input.addEventListener('cancel', () => finish([]));
    document.body.appendChild(input);
    window.addEventListener('focus', onFocus, { once: true });
    input.click();
  });
}

/** Installs window.winshaw backed by HTTP RPC + WebSocket when running inside a standard browser. */
export function createWebBridge(): { api: WinshawAPI; control: WebBridgeControl } {
  const eventListeners = new Set<(event: AppEvent) => void>();
  const bufferedEvents: AppEvent[] = [];
  const promptListeners = new Set<(prompts: WebPrompt[]) => void>();
  const authListeners = new Set<() => void>();
  let activePrompts: WebPrompt[] = [];
  let directoryPicker: (() => Promise<string | null>) | undefined;
  let socket: WebSocket | null = null;
  let socketEnabled = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectDelay = 500;
  const pendingOutbound: unknown[] = [];

  const notifyPrompts = () => {
    const snapshot = [...activePrompts];
    for (const listener of promptListeners) listener(snapshot);
  };
  const notifyAuthRequired = () => {
    for (const listener of authListeners) listener();
  };
  const dispatchEvent = (event: AppEvent) => {
    if (!eventListeners.size) {
      bufferedEvents.push(event);
      if (bufferedEvents.length > 4000) bufferedEvents.shift();
      return;
    }
    for (const listener of eventListeners) listener(event);
  };

  const sendWS = (payload: unknown) => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    } else if (socketEnabled) {
      pendingOutbound.push(payload);
      if (pendingOutbound.length > 500) pendingOutbound.shift();
    }
  };

  const openSocket = () => {
    if (!socketEnabled || (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING))) return;
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/ws`);
    socket = ws;
    ws.addEventListener('open', () => {
      reconnectDelay = 500;
      while (pendingOutbound.length && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(pendingOutbound.shift()));
      }
    });
    ws.addEventListener('message', event => {
      try {
        const payload = JSON.parse(String(event.data));
        if (!payload || typeof payload !== 'object') return;
        if (payload.type === 'web-prompt' && payload.prompt) {
          activePrompts = [...activePrompts.filter(item => item.id !== payload.prompt.id), payload.prompt];
          notifyPrompts();
        } else if (payload.type === 'web-prompt-closed' && typeof payload.id === 'string') {
          activePrompts = activePrompts.filter(item => item.id !== payload.id);
          notifyPrompts();
        } else {
          dispatchEvent(payload as AppEvent);
        }
      } catch { /* Ignore malformed frames. */ }
    });
    ws.addEventListener('close', () => {
      if (socket === ws) socket = null;
      if (!socketEnabled) return;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => openSocket(), reconnectDelay);
      reconnectDelay = Math.min(5000, reconnectDelay * 1.5);
    });
  };

  async function invoke<T = any>(method: string, ...args: unknown[]): Promise<T> {
    const response = await fetch(`/api/rpc/${encodeURIComponent(method)}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Winshaw-Client': '1' },
      body: JSON.stringify(args),
    });
    if (response.status === 401) {
      notifyAuthRequired();
      throw new Error('请先登录');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : `请求失败 (${response.status})`);
    return data.result as T;
  }

  async function uploadFilesToStaging(files: File[], kind: 'file' | 'key' | 'zmodem', asDirectory = false, batch = uid(), signal?: AbortSignal): Promise<string[]> {
    if (!files.length) return [];
    const uploadedPaths: string[] = [];
    let rootFolder: string | undefined;
    for (const file of files) {
      const relative = asDirectory && (file as File & { webkitRelativePath?: string }).webkitRelativePath
        ? (file as File & { webkitRelativePath?: string }).webkitRelativePath!
        : file.name;
      const response = await fetch('/api/upload', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'X-Winshaw-Client': '1',
          'X-Upload-Batch': batch,
          'X-Upload-Kind': kind,
          'X-Upload-Path': encodeURIComponent(relative),
        },
        body: file, signal,
      });
      if (response.status === 401) { notifyAuthRequired(); throw new Error('请先登录'); }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : `上传失败 (${response.status})`);
      uploadedPaths.push(data.path);
      if (asDirectory && !rootFolder && data.batchDir) {
        const top = relative.replace(/^\/+/, '').split('/')[0];
        if (top) rootFolder = `${data.batchDir}/${top}`;
      }
    }
    return asDirectory && rootFolder ? [rootFolder] : uploadedPaths;
  }

  const api: WinshawAPI = {
    listSSHKeys: () => invoke('listSSHKeys'),
    importSSHKey: input => invoke('importSSHKey', input),
    renameSSHKey: (id, name) => invoke('renameSSHKey', id, name),
    deleteSSHKey: id => invoke('deleteSSHKey', id),
    exportSSHKey: async id => {
      const result = await invoke<{ filename: string; content: string }>('exportSSHKeyData', id);
      triggerDownload(result.filename, result.content);
      return true;
    },
    aiConfig: () => invoke('aiConfig'),
    saveAIConfig: config => invoke('saveAIConfig', config),
    askAI: request => invoke('askAI', request),
    cancelAI: id => invoke('cancelAI', id),
    bootstrap: () => invoke('bootstrap'),
    saveSession: (session, credentials) => invoke('saveSession', session, credentials),
    deleteSession: id => invoke('deleteSession', id),
    createGroup: name => invoke('createGroup', name),
    renameGroup: (name, nextName) => invoke('renameGroup', name, nextName),
    deleteGroup: name => invoke('deleteGroup', name),
    saveSettings: settings => invoke('saveSettings', settings),
    saveSnippets: snippets => invoke('saveSnippets', snippets),
    saveBookmarks: bookmarks => invoke('saveBookmarks', bookmarks),
    importSessions: async format => {
      const files = await pickBrowserFiles({ accept: format === 'json' ? '.json,application/json' : undefined, multiple: false });
      if (!files[0]) return null;
      const text = await files[0].text();
      return invoke('importSessionsText', format, text);
    },
    exportSessions: async selection => {
      const result = await invoke<{ filename: string; content: string }>('exportSessionsData', selection);
      triggerDownload(result.filename, result.content);
      return true;
    },
    connect: (id, credentials) => invoke('connect', id, credentials),
    disconnect: id => invoke('disconnect', id),
    duplicateSSHChannel: id => invoke('duplicateSSHChannel', id),
    openLocalShell: () => invoke('openLocalShell'),
    terminalWrite: (id, data) => sendWS({ type: 'terminalWrite', id, data }),
    terminalWriteBinary: (id, data) => sendWS({ type: 'terminalWriteBinary', id, data }),
    terminalResize: (id, cols, rows) => sendWS({ type: 'terminalResize', id, cols, rows }),
    exportLog: async id => {
      const result = await invoke<{ filename: string; content: string }>('exportLogData', id);
      triggerDownload(result.filename, result.content);
      return true;
    },
    listFiles: location => invoke('listFiles', location),
    mutateFile: mutation => invoke('mutateFile', mutation),
    readText: location => invoke('readText', location),
    writeText: document => invoke('writeText', document),
    enqueueTransfer: request => invoke('enqueueTransfer', request),
    controlTransfer: (id, action) => invoke('controlTransfer', id, action),
    pickPath: async kind => {
      if (kind === 'directory') {
        if (!directoryPicker) return [];
        const picked = await directoryPicker();
        return picked ? [picked] : [];
      }
      if (kind === 'upload-directory') {
        const files = await pickBrowserFiles({ directory: true });
        return uploadFilesToStaging(files, 'file', true);
      }
      if (kind === 'key') {
        const files = await pickBrowserFiles({ multiple: false });
        return uploadFilesToStaging(files, 'key', false);
      }
      const files = await pickBrowserFiles({ multiple: kind === 'upload' });
      return uploadFilesToStaging(files, 'file', false);
    },
    droppedFilePath: () => '',
    uploadDroppedFiles: files => uploadFilesToStaging(files, 'file', false),
    revealPath: async targetPath => {
      const link = document.createElement('a');
      link.href = `/api/download?path=${encodeURIComponent(targetPath)}`;
      link.download = '';
      document.body.appendChild(link);
      link.click();
      link.remove();
    },
    knownHosts: () => invoke('knownHosts'),
    forgetHost: host => invoke('forgetHost', host),
    onEvent: callback => {
      eventListeners.add(callback);
      if (bufferedEvents.length) {
        for (const event of bufferedEvents.splice(0)) callback(event);
      }
      return () => { eventListeners.delete(callback); };
    },
  };

  const control: WebBridgeControl = {
    connectSocket() {
      socketEnabled = true;
      openSocket();
    },
    disconnectSocket() {
      socketEnabled = false;
      clearTimeout(reconnectTimer);
      socket?.close();
      socket = null;
      activePrompts = [];
      notifyPrompts();
    },
    async pickZmodemFiles(id, signal) {
      const files = await pickBrowserFiles({ multiple: true });
      if (files.some(file => file.size > 512 * 1024 * 1024)) throw new Error('浏览器单文件上传不能超过 512 MiB');
      return uploadFilesToStaging(files, 'zmodem', false, id, signal);
    },
    respondPrompt(id, value) {
      sendWS({ type: 'prompt-response', id, value });
      activePrompts = activePrompts.filter(item => item.id !== id);
      notifyPrompts();
    },
    onPrompt(listener) {
      promptListeners.add(listener);
      listener([...activePrompts]);
      return () => { promptListeners.delete(listener); };
    },
    onAuthRequired(listener) {
      authListeners.add(listener);
      return () => { authListeners.delete(listener); };
    },
    setDirectoryPicker(picker) {
      directoryPicker = picker;
    },
    async authStatus() {
      const res = await fetch('/api/auth/status', { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`服务不可用 (${res.status})`);
      return res.json();
    },
    async login(password: string) {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Winshaw-Client': '1' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : '登录失败');
    },
    async logout() {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-Winshaw-Client': '1' },
      });
      this.disconnectSocket();
      notifyAuthRequired();
    },
  };

  return { api, control };
}
