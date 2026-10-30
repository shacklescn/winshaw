export const LINUX_DISTRIBUTIONS = ['ubuntu', 'debian', 'fedora', 'rhel', 'centos', 'rocky', 'almalinux', 'alpine', 'arch', 'opensuse', 'sles', 'kali', 'raspbian'] as const;
export type LinuxDistribution = typeof LINUX_DISTRIBUTIONS[number];

export interface RemoteSystem {
  family: 'linux' | 'macos' | 'windows' | 'freebsd';
  distribution?: LinuxDistribution;
}

export function normalizeRemoteSystem(input: unknown): RemoteSystem | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const value = input as Record<string, unknown>;
  if (value.family === 'macos' || value.family === 'windows' || value.family === 'freebsd') return { family: value.family };
  if (value.family !== 'linux') return undefined;
  if (typeof value.distribution === 'string' && LINUX_DISTRIBUTIONS.includes(value.distribution as LinuxDistribution)) return { family: 'linux', distribution: value.distribution as LinuxDistribution };
  return { family: 'linux' };
}

const distributionLabels: Record<LinuxDistribution, string> = { ubuntu: 'Ubuntu', debian: 'Debian', fedora: 'Fedora', rhel: 'Red Hat Enterprise Linux', centos: 'CentOS', rocky: 'Rocky Linux', almalinux: 'AlmaLinux', alpine: 'Alpine Linux', arch: 'Arch Linux', opensuse: 'openSUSE', sles: 'SUSE Linux Enterprise', kali: 'Kali Linux', raspbian: 'Raspberry Pi OS' };
export function remoteSystemLabel(system?: RemoteSystem): string {
  if (!system) return 'SSH';
  if (system.family === 'linux') return system.distribution ? distributionLabels[system.distribution] : 'Linux';
  return { macos: 'macOS', windows: 'Windows', freebsd: 'FreeBSD' }[system.family];
}
