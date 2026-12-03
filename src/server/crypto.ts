import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface SecretCodec {
  encrypt(text: string): Promise<Buffer>;
  decrypt(buffer: Buffer): Promise<string>;
}

const MAGIC = Buffer.from('WSH1', 'ascii');
const IV_BYTES = 12;
const TAG_BYTES = 16;

function loadOrCreateMasterKey(dataDir: string, envSecret?: string): Buffer {
  if (envSecret && envSecret.trim()) {
    return scryptSync(envSecret, 'winshaw-container-secret-v1', 32);
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const keyFile = path.join(dataDir, '.master.key');
  if (existsSync(keyFile)) {
    const raw = readFileSync(keyFile, 'utf8').trim();
    const key = Buffer.from(raw, 'hex');
    if (key.length !== 32) throw new Error('主密钥文件已损坏，请检查数据目录中的 .master.key');
    return key;
  }
  const key = randomBytes(32);
  const temp = `${keyFile}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temp, `${key.toString('hex')}\n`, { mode: 0o600 });
  renameSync(temp, keyFile);
  return key;
}

/** AES-256-GCM secret codec for headless Linux containers where OS keychain APIs are unavailable. */
export function createSecretCodec(dataDir: string, envSecret?: string): SecretCodec {
  const key = loadOrCreateMasterKey(dataDir, envSecret);
  return {
    async encrypt(text: string): Promise<Buffer> {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([MAGIC, iv, tag, encrypted]);
    },
    async decrypt(buffer: Buffer): Promise<string> {
      if (!Buffer.isBuffer(buffer) || buffer.length < MAGIC.length + IV_BYTES + TAG_BYTES) throw new Error('密文格式无效');
      if (!buffer.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('密文版本不受支持');
      const iv = buffer.subarray(MAGIC.length, MAGIC.length + IV_BYTES);
      const tag = buffer.subarray(MAGIC.length + IV_BYTES, MAGIC.length + IV_BYTES + TAG_BYTES);
      const ciphertext = buffer.subarray(MAGIC.length + IV_BYTES + TAG_BYTES);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    },
  };
}
