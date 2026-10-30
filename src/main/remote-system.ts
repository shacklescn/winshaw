import type { Client, ClientChannel } from 'ssh2';
import { LINUX_DISTRIBUTIONS, type LinuxDistribution, type RemoteSystem } from '../shared/remote-system';

const POSIX_PROBE = `sh -c 'uname -s; if [ -r /etc/os-release ]; then cat /etc/os-release; elif [ -r /usr/lib/os-release ]; then cat /usr/lib/os-release; fi'`;
const WINDOWS_PROBE = 'powershell.exe -NoLogo -NoProfile -NonInteractive -Command "[Environment]::OSVersion.Platform"';
const MAX_PROBE_BYTES = 16 * 1024;
const PROBE_TIMEOUT = 3000;

/** Treat remote release metadata as data, never as shell instructions. */
export function parseRemoteSystem(output: string): RemoteSystem | undefined {
  const lines = output.trim().split(/\r?\n/), kernel = lines[0]?.trim();
  if (kernel === 'Darwin') return { family: 'macos' };
  if (kernel === 'FreeBSD') return { family: 'freebsd' };
  if (kernel === 'Win32NT' || /^(?:MINGW\w*|MSYS\w*|CYGWIN\w*)_NT-[\d.]+/.test(kernel)) return { family: 'windows' };
  if (kernel !== 'Linux') return undefined;
  const line = lines.slice(1).find(value => /^ID=/.test(value));
  const match = line?.match(/^ID=(?:"([a-z0-9._-]+)"|'([a-z0-9._-]+)'|([a-z0-9._-]+))\s*$/);
  let id = match?.[1] ?? match?.[2] ?? match?.[3];
  if (id === 'opensuse-leap' || id === 'opensuse-tumbleweed') id = 'opensuse';
  return id && LINUX_DISTRIBUTIONS.includes(id as LinuxDistribution) ? { family: 'linux', distribution: id as LinuxDistribution } : { family: 'linux' };
}

interface ProbeBudget { deadline: number; bytes: number; exhausted: boolean }
function execProbe(client: Client, command: string, budget: ProbeBudget, signal: AbortSignal): Promise<string> {
  return new Promise(resolve => {
    if (signal.aborted || budget.exhausted || Date.now() >= budget.deadline) { resolve(''); return; }
    let channel: ClientChannel | undefined, settled = false, output = '';
    const finish = (result = '') => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal.removeEventListener('abort', cancel);
      channel?.destroy(); resolve(result);
    };
    const cancel = () => finish();
    const timer = setTimeout(() => { budget.exhausted = true; finish(); }, Math.max(1, budget.deadline - Date.now()));
    signal.addEventListener('abort', cancel, { once: true });
    try {
      client.exec(command, { pty: false }, (error, stream) => {
        if (error) { finish(); return; }
        channel = stream;
        stream.on('error', () => finish()); stream.stderr.on('error', () => finish());
        if (settled || signal.aborted) { stream.destroy(); return; }
        const consume = (data: Buffer | string, stdout: boolean) => {
          if (settled) return;
          budget.bytes += Buffer.byteLength(data);
          if (budget.bytes > MAX_PROBE_BYTES) { budget.exhausted = true; finish(); return; }
          if (stdout) output += data.toString();
        };
        stream.on('data', (data: Buffer) => consume(data, true));
        stream.stderr.on('data', (data: Buffer) => consume(data, false));
        stream.once('close', (code: number | null) => finish(code === 0 ? output : ''));
      });
    } catch { finish(); }
  });
}

/** Independent, bounded, non-interactive channels never enter the user's terminal. */
export async function probeRemoteSystem(client: Client, signal: AbortSignal): Promise<RemoteSystem | undefined> {
  const budget: ProbeBudget = { deadline: Date.now() + PROBE_TIMEOUT, bytes: 0, exhausted: false };
  for (const command of [POSIX_PROBE, WINDOWS_PROBE]) {
    const output = await execProbe(client, command, budget, signal);
    if (signal.aborted || budget.exhausted) return undefined;
    const system = parseRemoteSystem(output);
    if (system) return system;
  }
  return undefined;
}
