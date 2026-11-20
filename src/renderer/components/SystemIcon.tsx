import { SquareTerminal } from 'lucide-react';
import { remoteSystemLabel, type LinuxDistribution, type RemoteSystem } from '../../shared/remote-system';
import almalinux from '../assets/systems/almalinux.svg';
import alpine from '../assets/systems/alpine.svg';
import arch from '../assets/systems/arch.svg';
import centos from '../assets/systems/centos.svg';
import debian from '../assets/systems/debian.svg';
import fedora from '../assets/systems/fedora.svg';
import freebsd from '../assets/systems/freebsd.svg';
import kali from '../assets/systems/kali.svg';
import linux from '../assets/systems/linux.png';
import macos from '../assets/systems/macos.svg';
import opensuse from '../assets/systems/opensuse.svg';
import raspbian from '../assets/systems/raspbian.svg';
import rhel from '../assets/systems/rhel.svg';
import rocky from '../assets/systems/rocky.svg';
import sles from '../assets/systems/sles.svg';
import ubuntu from '../assets/systems/ubuntu.svg';
import windows from '../assets/systems/windows.svg';

const artwork = {
  ubuntu, debian, fedora, rhel, centos, rocky, almalinux, alpine, arch, opensuse, sles, kali, raspbian,
  linux, macos, windows, freebsd,
} satisfies Record<LinuxDistribution | RemoteSystem['family'], string>;

export function SystemIcon({ system, size = 18 }: { system?: RemoteSystem; size?: number }) {
  const kind = system?.distribution ?? system?.family;
  const label = remoteSystemLabel(system);
  return <span className="system-icon" role="img" aria-label={label} data-system={kind ?? 'unknown'}
    title={system ? `上次识别：${label}` : '系统尚未识别'} style={{ width: size, height: size }}>
    {kind
      ? <img src={artwork[kind]} alt="" width={size} height={size} draggable={false}/>
      : <SquareTerminal aria-hidden="true" size={size} strokeWidth={1.6}/>}
  </span>;
}
