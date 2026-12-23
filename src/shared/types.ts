import type { AIConfig, AISaveConfig, AIRequest, AIReply } from './ai';
import type { SavedSSHKey, ImportSSHKey } from './ssh-keys';
import type { RemoteSystem } from './remote-system';
export type AuthMethod = 'password' | 'key' | 'agent';
export interface TunnelRule {
  id: string; kind: 'local' | 'remote'; bindPort: number; targetHost: string; targetPort: number;
}
export interface Session {
  id: string; name: string; group: string; host: string; port: number; username: string;
  auth: AuthMethod; privateKeyPath?: string; savedKeyId?: string; favorite: boolean; color: string;
  tags: string[]; keepalive: number; remotePath: string; jumpSessionId?: string;
  tunnels: TunnelRule[]; lastConnected?: number; hasSavedSecret?: boolean; remoteSystem?: RemoteSystem;
}
export interface Credentials { password?: string; passphrase?: string; remember?: boolean }
export interface Snippet { id: string; name: string; command: string }
export interface Bookmark { id: string; name: string; path: string; side: 'local' | 'remote'; sessionId?: string }
export interface Settings {
  theme: 'dark' | 'light';
  fontSize: number;
  localPath: string;
  showHidden: boolean;
  terminalWheelSendsArrows: boolean;
}
export interface AppState { version: 1; sessions: Session[]; groups: string[]; snippets: Snippet[]; bookmarks: Bookmark[]; settings: Settings }
export type ConnectionStatus = 'connecting' | 'authenticating' | 'ready' | 'disconnected' | 'failed' | 'closing';
export interface ConnectionInfo {
  id: string; sessionId: string; name: string; host: string; username: string;
  status: ConnectionStatus; error?: string; startedAt: number; kind?: 'ssh' | 'local';
}
export interface HostKeyRequest { host: string; port: number; fingerprint: string; previous?: string }
export interface AuthPrompt { name: string; instructions: string; prompts: { prompt: string; echo: boolean }[] }
export type WebPrompt =
  | { id: string; kind: 'host-key'; title: string; message: string; detail: string; buttons: string[]; danger?: boolean }
  | { id: string; kind: 'auth'; prompt: AuthPrompt }
  | { id: string; kind: 'zmodem-upload'; session: string }
  | { id: string; kind: 'zmodem-download'; session: string; name: string; size: number };
export interface FileLocation { side: 'local' | 'remote'; path: string; connectionId?: string }
export interface FileEntry {
  name: string; path: string; type: 'directory' | 'file' | 'symlink'; size: number; mtime: number; mode: number;
}
export interface DirectoryListing { path: string; entries: FileEntry[] }
export type FileMutation =
  | { kind: 'mkdir'; location: FileLocation }
  | { kind: 'rename'; location: FileLocation; newPath: string }
  | { kind: 'delete'; location: FileLocation }
  | { kind: 'chmod'; location: FileLocation; mode: number };
export interface TextDocument { location: FileLocation; content: string; size: number; mtime: number }
export type ConflictPolicy = 'skip' | 'overwrite' | 'rename';
export interface TransferRequest { source: FileLocation; destination: FileLocation; conflict: ConflictPolicy }
export type TransferStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled' | 'skipped';
export interface TransferTask extends TransferRequest {
  id: string; name: string; status: TransferStatus; transferred: number; total: number;
  speed: number; error?: string; createdAt: number; completedAt?: number;
}
export type TransferAction = 'pause' | 'resume' | 'cancel' | 'retry' | 'remove';
export type AppEvent =
  | { type: 'connection'; connection: ConnectionInfo }
  | { type: 'terminal'; connectionId: string; data: string }
  | { type: 'transfer'; task: TransferTask }
  | { type: 'transfer-removed'; id: string }
  | { type: 'state'; state: AppState }
  | { type: 'menu'; action: 'new-session' | 'local-shell' | 'files' | 'terminal' | 'search' | 'close-tab' | 'terminal-preferences' };
export interface ImportResult { sessions: Session[]; warnings: string[] }
export interface ExportSessionSelection {
  sessionIds: string[];
  /** Explicit group metadata, including empty groups. Member sessions are selected by ID. */
  groups: string[];
  omitUnselectedJumpLinks?: boolean;
}
export interface Bootstrap { state: AppState; home: string; platform: string; version: string; connections: ConnectionInfo[]; transfers: TransferTask[]; runtime?: 'electron' | 'web' }
export interface WinshawAPI {
  listSSHKeys(): Promise<SavedSSHKey[]>;
  importSSHKey(input: ImportSSHKey): Promise<SavedSSHKey>;
  renameSSHKey(id: string, name: string): Promise<SavedSSHKey>;
  deleteSSHKey(id: string): Promise<void>;
  exportSSHKey(id: string): Promise<boolean>;
  aiConfig(): Promise<AIConfig>;
  saveAIConfig(config: AISaveConfig): Promise<AIConfig>;
  askAI(request: AIRequest): Promise<AIReply>;
  cancelAI(id: string): Promise<void>;
  bootstrap(): Promise<Bootstrap>;
  saveSession(session: Session, credentials?: Credentials): Promise<Session>;
  deleteSession(id: string): Promise<void>;
  createGroup(name: string): Promise<AppState>;
  renameGroup(name: string, nextName: string): Promise<AppState>;
  deleteGroup(name: string): Promise<AppState>;
  saveSettings(settings: Partial<Settings>): Promise<AppState>;
  saveSnippets(snippets: Snippet[]): Promise<AppState>;
  saveBookmarks(bookmarks: Bookmark[]): Promise<AppState>;
  importSessions(format: 'json' | 'openssh'): Promise<ImportResult | null>;
  exportSessions(selection?: ExportSessionSelection): Promise<boolean>;
  connect(sessionId: string, credentials?: Credentials): Promise<ConnectionInfo>;
  disconnect(connectionId: string): Promise<void>;
  duplicateSSHChannel(connectionId: string): Promise<ConnectionInfo>;
  openLocalShell(): Promise<ConnectionInfo>;
  terminalWrite(connectionId: string, data: string): void;
  terminalWriteBinary(connectionId: string, data: string): void;
  terminalResize(connectionId: string, cols: number, rows: number): void;
  exportLog(connectionId: string): Promise<boolean>;
  listFiles(location: FileLocation): Promise<DirectoryListing>;
  mutateFile(mutation: FileMutation): Promise<void>;
  readText(location: FileLocation): Promise<TextDocument>;
  writeText(document: TextDocument): Promise<TextDocument>;
  enqueueTransfer(request: TransferRequest): Promise<TransferTask[]>;
  controlTransfer(id: string, action: TransferAction): Promise<void>;
  pickPath(kind: 'file' | 'directory' | 'upload' | 'upload-directory' | 'key'): Promise<string[]>;
  droppedFilePath(file: File): string;
  uploadDroppedFiles?(files: File[]): Promise<string[]>;
  revealPath(path: string): Promise<void>;
  knownHosts(): Promise<Record<string, string>>;
  forgetHost(host: string): Promise<void>;
  onEvent(callback: (event: AppEvent) => void): () => void;
}
declare global { interface Window { winshaw: WinshawAPI } }
