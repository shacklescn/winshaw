import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 2 * 1024 * 1024;

export interface WebSocketClient {
  send(payload: unknown): void;
  close(code?: number): void;
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  try {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch { /* Socket already closed. */ }
}

/** Minimal zero-dependency RFC 6455 WebSocket hub for terminal I/O and server-to-browser events. */
export class WebSocketHub {
  private readonly clients = new Set<{ socket: Duplex; client: WebSocketClient; alive: boolean }>();
  private readonly heartbeat: ReturnType<typeof setInterval>;

  constructor(private readonly hooks: {
    authorize(req: IncomingMessage): boolean;
    onConnect(client: WebSocketClient): void;
    onMessage(client: WebSocketClient, message: unknown): void;
    onClose?(client: WebSocketClient): void;
  }) {
    this.heartbeat = setInterval(() => {
      for (const entry of [...this.clients]) {
        if (!entry.alive) { entry.socket.destroy(); this.clients.delete(entry); continue; }
        entry.alive = false;
        try { entry.socket.write(encodeFrame(0x9, Buffer.alloc(0))); } catch { entry.socket.destroy(); this.clients.delete(entry); }
      }
    }, 30000);
    this.heartbeat.unref();
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const key = req.headers['sec-websocket-key'];
    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    if (upgrade !== 'websocket' || typeof key !== 'string' || !key.trim()) {
      rejectUpgrade(socket, 400, 'Bad Request'); return;
    }
    if (!this.hooks.authorize(req)) {
      rejectUpgrade(socket, 401, 'Unauthorized'); return;
    }
    const accept = createHash('sha1').update(`${key.trim()}${WS_GUID}`).digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    let closed = false;
    const client: WebSocketClient = {
      send: payload => {
        if (closed || socket.destroyed) return;
        try { socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(payload), 'utf8'))); } catch { socket.destroy(); }
      },
      close: (code = 1000) => {
        if (closed || socket.destroyed) return;
        closed = true;
        const body = Buffer.alloc(2);
        body.writeUInt16BE(code, 0);
        try { socket.end(encodeFrame(0x8, body)); } catch { socket.destroy(); }
      },
    };
    const entry = { socket, client, alive: true };
    this.clients.add(entry);

    let buffer: Buffer = Buffer.alloc(0);
    let fragments: Buffer[] = [];
    let fragmentOpcode = 0;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      this.clients.delete(entry);
      this.hooks.onClose?.(client);
    };

    const processBuffer = () => {
      while (buffer.length >= 2) {
        const b0 = buffer[0], b1 = buffer[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        if (!masked) { client.close(1002); socket.destroy(); return; }
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buffer.length < 4) return;
          len = buffer.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buffer.length < 10) return;
          const big = buffer.readBigUInt64BE(2);
          if (big > BigInt(MAX_FRAME_BYTES)) { client.close(1009); socket.destroy(); return; }
          len = Number(big);
          offset = 10;
        }
        if (len > MAX_FRAME_BYTES) { client.close(1009); socket.destroy(); return; }
        const frameLen = offset + 4 + len;
        if (buffer.length < frameLen) return;
        const mask = buffer.subarray(offset, offset + 4);
        const payload = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) payload[i] = buffer[offset + 4 + i] ^ mask[i & 3];
        buffer = buffer.subarray(frameLen);
        entry.alive = true;

        if (opcode === 0x8) { client.close(1000); socket.destroy(); return; }
        if (opcode === 0x9) { try { socket.write(encodeFrame(0xA, payload)); } catch { socket.destroy(); } continue; }
        if (opcode === 0xA) continue;
        if (opcode === 0x1 || opcode === 0x2) {
          if (fin) {
            this.deliver(client, opcode, payload);
          } else {
            fragmentOpcode = opcode;
            fragments = [payload];
          }
        } else if (opcode === 0x0) {
          if (!fragmentOpcode) { client.close(1002); socket.destroy(); return; }
          fragments.push(payload);
          const total = fragments.reduce((sum, part) => sum + part.length, 0);
          if (total > MAX_FRAME_BYTES) { client.close(1009); socket.destroy(); return; }
          if (fin) {
            const full = Buffer.concat(fragments, total);
            const op = fragmentOpcode;
            fragments = []; fragmentOpcode = 0;
            this.deliver(client, op, full);
          }
        } else {
          client.close(1002); socket.destroy(); return;
        }
      }
    };

    socket.on('data', (chunk: Buffer) => {
      if (closed) return;
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      processBuffer();
    });
    socket.on('close', cleanup);
    socket.on('error', cleanup);
    socket.on('end', cleanup);

    this.hooks.onConnect(client);
    if (head.length) {
      buffer = head;
      processBuffer();
    }
  }

  private deliver(client: WebSocketClient, opcode: number, payload: Buffer): void {
    if (opcode !== 0x1) return;
    try {
      const message = JSON.parse(payload.toString('utf8'));
      this.hooks.onMessage(client, message);
    } catch { /* Ignore malformed frames. */ }
  }

  broadcast(payload: unknown): void {
    for (const entry of this.clients) entry.client.send(payload);
  }

  size(): number { return this.clients.size; }

  closeAll(): void {
    clearInterval(this.heartbeat);
    for (const entry of [...this.clients]) {
      entry.client.close(1001);
      entry.socket.destroy();
    }
    this.clients.clear();
  }
}
