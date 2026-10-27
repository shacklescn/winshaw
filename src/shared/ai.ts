export type AIProvider = 'compatible' | 'ollama';
export type AIMode = 'command' | 'error' | 'logs';
export interface AIConfig { provider: AIProvider; baseUrl: string; model: string; hasApiKey: boolean }
export interface AISaveConfig { provider: AIProvider; baseUrl: string; model: string; apiKey?: string; clearApiKey?: boolean }
export interface AIRequest { id: string; mode: AIMode; prompt: string; context?: string }
export interface AIReply { id: string; text: string }
