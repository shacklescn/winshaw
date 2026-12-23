import { once } from 'node:events';
import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { decodeHeader, Encoding, Frame, Receiver, ReceiverEvent, Sender, SenderEvent } from 'zmodem2';

export interface DownloadTarget {
  stream: Writable;
  commit?(): Promise<void>;
  discard?(): Promise<void>;
}

export interface ZmodemFiles {
  upload(session: string, signal: AbortSignal): Promise<string[]>;
  download(session: string, name: string, size: number, signal: AbortSignal): Promise<DownloadTarget | null>;
}

const PREFIX = Buffer.from('**\x18B');
const HEX_LENGTH = 14;
const HEADER_LENGTH = PREFIX.length + HEX_LENGTH;
const CANCEL = Buffer.concat([Buffer.alloc(8, 0x18), Buffer.alloc(8, 0x08)]);
const CANCELLED = '传输已取消';

export function transferName(remoteName: string): string {
  const name = path.win32.basename(remoteName).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '_').trim();
  return !name || name === '.' || name === '..' ? 'download.bin' : name;
}

/** Detect complete, CRC-checked ZHEX handshakes before any bytes reach the UTF-8 decoder. */
export function findHandshake(bytes: Buffer) {
  let start = bytes.indexOf(PREFIX);
  while (start !== -1) {
    const end = start + HEADER_LENGTH;
    if (end > bytes.length) return { start };
    try {
      const { frame } = decodeHeader(Encoding.ZHEX, bytes.subarray(start + PREFIX.length, end));
      if (frame === Frame.ZRINIT || frame === Frame.ZRQINIT) return { start, frame };
    } catch { /* Ordinary terminal output can contain a similar prefix. */ }
    start = bytes.indexOf(PREFIX, start + 1);
  }
  for (let n = Math.min(bytes.length, PREFIX.length - 1); n > 0; n--) {
    if (bytes.subarray(-n).equals(PREFIX.subarray(0, n))) return { start: bytes.length - n };
  }
  return { start: bytes.length };
}

// Older rz versions leave the PTY's VDISCARD (^O) and VLNEXT (^V) functions enabled.
// Quote these two bytes using ZDLE even if the peer didn't request full ESCCTL.
function uploadBytes(sender: Sender) {
  const bytes = sender.drainOutgoing();
  if (!bytes.includes(0x0f) && !bytes.includes(0x16)) return bytes;
  const escaped = Buffer.allocUnsafe(bytes.length * 2);
  let offset = 0;
  for (const byte of bytes) {
    if (byte === 0x0f || byte === 0x16) {
      escaped[offset++] = 0x18;
      escaped[offset++] = byte ^ 0x40;
    } else escaped[offset++] = byte;
  }
  return escaped.subarray(0, offset);
}

async function writeBytes(to: Writable, bytes: Uint8Array, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!bytes.length) return;
  if (to.destroyed || to.writableEnded) throw new Error('传输通道已关闭');
  if (!to.write(bytes)) await once(to, 'drain', { signal });
}

/** One batch belongs to one PTY, including when several channels share an SSH transport. */
class Batch {
  private readonly controller = new AbortController();
  private readonly signal = this.controller.signal;
  private timer?: NodeJS.Timeout;
  private file?: FileHandle;
  private uploads: string[] = [];
  private target?: DownloadTarget;
  private name = '';
  private transferred = 0;
  private size = 0;
  private lastProgress = 0;
  private cancelPrefix = 0;
  private readonly protocol: Sender | Receiver;

  constructor(
    private readonly session: string,
    private readonly files: ZmodemFiles,
    private readonly wire: Writable,
    private readonly report: (message: string) => void,
    private readonly end: (error?: string, downloading?: boolean) => void,
    readonly uploading: boolean,
  ) {
    this.protocol = uploading ? new Sender(false) : new Receiver();
    this.touch();
  }

  private touch() {
    if (this.timer) this.timer.refresh();
    else this.timer = setTimeout(() => this.stop('传输超时'), 90000);
  }

  stop(error?: string) {
    if (this.signal.aborted) return;
    clearTimeout(this.timer);
    this.controller.abort();
    this.target?.stream.destroy();
    void this.target?.discard?.().catch(() => {});
    void this.file?.close().catch(() => {});
    this.end(error, !!this.target);
  }

  private progress(action: string) {
    if (Date.now() - this.lastProgress < 500) return;
    this.lastProgress = Date.now();
    this.report(`\r\x1b[2K[ZMODEM] ${action} ${this.name} · ${Math.floor(100 * this.transferred / Math.max(1, this.size))}% · Ctrl+C 取消`);
  }

  private async nextUpload(sender: Sender) {
    await this.file?.close();
    this.file = undefined;
    const source = this.uploads.shift();
    if (!source) { sender.finishSession(); return; }
    const file = await open(source, 'r');
    if (this.signal.aborted) { await file.close(); return; }
    this.file = file;
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 0xffffffff) throw new Error('请选择小于 4 GiB 的普通文件');
    this.name = transferName(path.basename(source));
    this.size = stat.size;
    this.transferred = this.lastProgress = 0;
    sender.startFile(this.name, this.size, stat.mtimeMs);
    this.progress('上传');
  }

  private async sendData(sender: Sender) {
    const event = sender.pollEvent();
    if (event === SenderEvent.FileComplete || event === SenderEvent.FileSkipped) {
      const result = event === SenderEvent.FileSkipped ? '远端已跳过' : '上传完成';
      this.report(`\r\x1b[2K[ZMODEM] ${result} · ${this.name}\r\n`);
      await this.nextUpload(sender);
    }
    await writeBytes(this.wire, uploadBytes(sender), this.signal);
    for (let request = sender.pollFile(); request; request = sender.pollFile()) {
      this.signal.throwIfAborted();
      if (!this.file) throw new Error('本地文件已关闭');
      const { buffer, bytesRead } = await this.file.read(Buffer.allocUnsafe(request.len), 0, request.len, request.offset);
      if (bytesRead !== request.len) throw new Error('上传期间文件长度发生变化');
      sender.feedFile(buffer);
      await writeBytes(this.wire, uploadBytes(sender), this.signal);
      this.transferred = request.offset + bytesRead;
      this.progress('上传');
    }
    return event === SenderEvent.SessionComplete;
  }

  private async receiveData(receiver: Receiver) {
    let complete = false;
    for (let event = receiver.pollEvent(); event; event = receiver.pollEvent()) {
      if (event === ReceiverEvent.FileStart) {
        this.name = transferName(receiver.getFileName());
        this.size = receiver.getFileSize();
        this.transferred = this.lastProgress = 0;
        const target = await this.files.download(this.session, this.name, this.size, this.signal);
        if (!target) throw new Error(CANCELLED);
        if (this.signal.aborted) {
          target.stream.destroy();
          await target.discard?.();
          this.signal.throwIfAborted();
        }
        this.target = target;
        target.stream.on('error', () => this.stop('写入文件失败'));
        target.stream.on('close', () => {
          if (!target.stream.writableFinished) this.stop(CANCELLED);
        });
        this.progress('下载');
      } else if (event === ReceiverEvent.FileComplete) {
        if (!this.target || this.transferred !== this.size) throw new Error('下载文件长度不符');
        const target = this.target;
        target.stream.end();
        await finished(target.stream, { signal: this.signal, cleanup: true });
        this.signal.throwIfAborted();
        await target.commit?.();
        this.target = undefined;
        this.report(`\r\x1b[2K[ZMODEM] 下载完成 · ${this.name}\r\n`);
      } else if (event === ReceiverEvent.SessionComplete) {
        if (this.target) throw new Error('传输提前结束');
        complete = true;
      }
    }
    const data = receiver.drainFile();
    if (data.length) {
      this.transferred += data.length;
      if (!this.target || this.transferred > this.size) throw new Error('下载文件长度不符');
      await writeBytes(this.target.stream, data, this.signal);
      this.progress('下载');
    }
    // Withhold ZRPOS until the user has chosen the file and ZRINIT until the file is committed.
    await writeBytes(this.wire, receiver.drainOutgoing(), this.signal);
    return complete;
  }

  async feed(data: Buffer, initial: boolean): Promise<Buffer | undefined> {
    this.touch();
    const protocol = this.protocol;
    if (initial) {
      if (protocol instanceof Sender) {
        this.uploads = [...await this.files.upload(this.session, this.signal)];
        this.signal.throwIfAborted();
        if (!this.uploads.length) throw new Error(CANCELLED);
        await this.nextUpload(protocol);
      } else {
        await writeBytes(this.wire, protocol.drainOutgoing(), this.signal);
        data = data.subarray(HEADER_LENGTH);
      }
    }
    for (const byte of data) {
      this.cancelPrefix = byte === 0x18 ? this.cancelPrefix + 1 : 0;
      if (this.cancelPrefix === 5) throw new Error('远端已取消传输');
    }
    while (data.length) {
      this.signal.throwIfAborted();
      const consumed = protocol.feedIncoming(data);
      if (!consumed) throw new Error('无效的 ZMODEM 数据');
      data = data.subarray(consumed);
      const complete = protocol instanceof Sender ? await this.sendData(protocol) : await this.receiveData(protocol);
      if (complete) return data;
    }
  }
}

/** Pause the source during dialogs and storage I/O so the SSH window provides backpressure. */
export class ZmodemChannel {
  private batch?: Batch;
  private pending = Buffer.alloc(0);
  private flushTimer?: NodeJS.Timeout;
  private trailer = '';
  private closed = false;
  private draining?: NodeJS.Timeout;
  private drainDeadline?: NodeJS.Timeout;
  private drainFlush?: () => void;
  private tail = Buffer.alloc(0);
  constructor(
    private readonly source: Readable,
    private readonly wire: Writable,
    private readonly files: ZmodemFiles,
    private readonly session: string,
    private readonly output: (data: Buffer) => void,
  ) {
    source.on('data', (bytes: Buffer) => this.consume(bytes));
    source.once('close', () => this.close());
  }

  intercept(data: string | Buffer) {
    if (!this.batch) return false;
    if (data === '\x03') this.batch.stop(CANCELLED);
    return true;
  }

  close() {
    this.closed = true;
    clearTimeout(this.draining);
    clearTimeout(this.drainDeadline);
    clearTimeout(this.flushTimer);
    if (this.pending.length) this.output(this.pending);
    this.pending = Buffer.alloc(0);
    this.batch?.stop();
  }

  private drainAfterCancel(downloading: boolean) {
    // lrzsz may still send ZDATA or ZRPOS before returning CAN/backspace sequences.
    // Keep a bounded tail while those sequences arrive across multiple SSH packets.
    const flush = () => {
      clearTimeout(this.draining);
      clearTimeout(this.drainDeadline);
      this.draining = this.drainDeadline = undefined;
      this.drainFlush = undefined;
      const tail = this.tail;
      this.tail = Buffer.alloc(0);
      const marker = tail.indexOf(Buffer.alloc(5, 0x18));
      const start = marker >= 0 ? marker : tail.lastIndexOf(0x11) + 1;
      if (!start && marker < 0 && downloading) return;
      // Older sz may append an empty ZCRCE frame with a quoted CRC32 or a CRC16.
      const text = tail.subarray(start).toString('latin1')
        .replace(/\x18{5,}\x08*(?:\x18h(?:\xe7\x06k(?:\x18\xd1|\x91)|\xed\xae))?/g, '');
      if (text) this.consume(Buffer.from(text, 'latin1'));
    };
    this.drainDeadline = setTimeout(flush, 3000);
    this.drainFlush = flush;
  }

  private consume(bytes: Buffer) {
    if (this.closed) return;
    if (this.drainFlush) {
      this.tail = Buffer.concat([this.tail, bytes]).subarray(-8192);
      if (this.draining) this.draining.refresh();
      else this.draining = setTimeout(this.drainFlush, 120);
      return;
    }
    if (this.batch) { void this.process(this.batch, bytes, false); return; }
    // The library ends at the ZFIN checksum. The CR/LF trailer and final OO may arrive separately.
    while (this.trailer && bytes.length) {
      if ((bytes[0] & 0x7f) !== this.trailer.charCodeAt(0)) { this.trailer = ''; break; }
      this.trailer = this.trailer.slice(1);
      bytes = bytes.subarray(1);
    }
    if (!bytes.length) return;
    clearTimeout(this.flushTimer);
    const data = this.pending.length ? Buffer.concat([this.pending, bytes]) : bytes;
    this.pending = Buffer.alloc(0);
    const { start, frame } = findHandshake(data);
    if (start) this.output(data.subarray(0, start));
    if (start === data.length) return;
    if (frame === undefined) {
      this.pending = Buffer.from(data.subarray(start));
      this.flushTimer = setTimeout(() => {
        this.output(this.pending);
        this.pending = Buffer.alloc(0);
      }, this.pending.length < PREFIX.length ? 250 : 3000);
      return;
    }
    const report = (text: string) => { if (!this.closed) this.output(Buffer.from(text)); };
    this.batch = new Batch(this.session, this.files, this.wire, report, (error, downloading) => {
      this.batch = undefined;
      if (error && !this.closed) {
        this.drainAfterCancel(!!downloading);
        if (this.wire.writable) this.wire.write(CANCEL);
        report(`\r\x1b[2K[ZMODEM] ${error}\r\n`);
      }
    }, frame === Frame.ZRINIT);
    void this.process(this.batch, data.subarray(start), true);
  }

  private async process(batch: Batch, data: Buffer, initial: boolean) {
    this.source.pause();
    try {
      const remaining = await batch.feed(data, initial);
      if (remaining && this.batch === batch) {
        this.trailer = batch.uploading ? '\r\n' : '\r\nOO';
        batch.stop();
        if (remaining.length) this.consume(remaining);
      }
    } catch (error) {
      batch.stop(error instanceof Error ? error.message.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 180) : '传输失败');
    } finally {
      if (!this.closed && (!this.batch || this.batch === batch)) this.source.resume();
    }
  }
}
