import { homedir } from 'node:os';
import path from 'node:path';
import { createWebServer } from './app';

async function main(): Promise<void> {
  const port = Number(process.env.WINSHAW_PORT || process.env.PORT || 3000);
  const host = process.env.WINSHAW_HOST || process.env.HOST || '0.0.0.0';
  const dataDir = process.env.WINSHAW_DATA_DIR || path.join(homedir(), '.winshaw-web');
  const localDir = process.env.WINSHAW_LOCAL_DIR || path.join(dataDir, 'workspace');
  const baseDir = typeof __dirname === 'string' ? __dirname : path.resolve(process.cwd(), 'dist/server');
  const staticDir = process.env.WINSHAW_STATIC_DIR || path.resolve(baseDir, '../renderer');
  const password = process.env.WINSHAW_PASSWORD;
  const secretKey = process.env.WINSHAW_SECRET_KEY;

  const running = await createWebServer({ host, port, dataDir, localDir, staticDir, password, secretKey });
  console.log(`winshaw web server listening on http://${host}:${running.port}`);
  console.log(`data directory: ${dataDir}`);
  console.log(`local workspace: ${localDir}`);
  if (!password) console.log('note: WINSHAW_PASSWORD is not set; set it before exposing winshaw on an untrusted network.');

  let exiting = false;
  const shutdown = async (signal: string) => {
    if (exiting) return;
    exiting = true;
    console.log(`received ${signal}, shutting down...`);
    await running.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch(error => {
  console.error('winshaw web server failed to start:', error);
  process.exit(1);
});
