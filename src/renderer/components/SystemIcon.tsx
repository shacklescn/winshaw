import { Apple, Server } from 'lucide-react';
import { remoteSystemLabel, type RemoteSystem } from '../../shared/remote-system';

/** Small vector marks, selected from observed system metadata rather than names. */
export function SystemIcon({ system, size = 18 }: { system?: RemoteSystem; size?: number }) {
  const kind = system?.distribution || system?.family;
  const label = remoteSystemLabel(system);
  const mark = (() => {
    if (!kind) return <Server size={size}/>;
    if (kind === 'macos') return <Apple size={size} fill="currentColor" strokeWidth={1.4}/>;
    if (kind === 'windows') return <svg viewBox="0 0 24 24" fill="#1689d8"><path d="M2 4.5 10.5 3v8.2H2zm10-1.8L22 1v10.2H12zM2 12.7h8.5V21L2 19.5zm10 0h10V23l-10-1.7z"/></svg>;
    if (kind === 'ubuntu') return <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#e95420"/><circle cx="12" cy="12" r="5.1" fill="none" stroke="white" strokeWidth="2"/>{[0, 120, 240].map(angle => <g key={angle} transform={`rotate(${angle} 12 12)`}><path d="M12 4.8v3" stroke="#e95420" strokeWidth="3"/><circle cx="12" cy="5" r="2.1" fill="white" stroke="#e95420" strokeWidth=".8"/></g>)}</svg>;
    if (kind === 'debian') return <svg viewBox="0 0 24 24" fill="none"><path d="M13.7 21c-7-3.4-9-8.6-6.5-13.8 1.8-3.8 7-5 10-2 2.5 2.6 1.8 7-1.5 8.3-2.6 1.1-5.6-.5-5.3-3 .2-2 2.3-2.8 3.7-1.8" stroke="#cf174c" strokeWidth="1.9" strokeLinecap="round"/></svg>;
    if (kind === 'centos') return <svg viewBox="0 0 24 24"><g transform="rotate(45 12 12)">{[['#a84b93', 2, 2], ['#e6b634', 12.5, 2], ['#759c40', 2, 12.5], ['#337bb0', 12.5, 12.5]].map(([fill, x, y]) => <rect key={String(fill)} x={x} y={y} width="9.5" height="9.5" rx=".6" fill={String(fill)} stroke="white" strokeWidth=".7"/>)}</g></svg>;
    if (kind === 'alpine' || kind === 'arch' || kind === 'rocky') return <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill={kind === 'rocky' ? '#10b981' : kind === 'arch' ? '#1793d1' : '#0d597f'}/><path d={kind === 'arch' ? 'm12 3 8.5 17-6-3-2.5-7-2.5 7-6 3z' : 'm3 17 6-9 4 5 3-3 5 7h-5l-3-2-3 2z'} fill="white"/></svg>;
    if (kind === 'freebsd') return <svg viewBox="0 0 24 24"><path d="m5 7-2-5 6 3a9 9 0 0 1 7 0l6-3-2 6a9 9 0 1 1-15-1" fill="#d93832"/><circle cx="14" cy="9" r="3" fill="#ff9b8d"/></svg>;
    const badges: Record<string, { color: string; letter: string }> = { fedora: { color: '#2966a5', letter: 'f' }, rhel: { color: '#d52c2c', letter: 'R' }, almalinux: { color: '#1a6787', letter: 'A' }, opensuse: { color: '#67a63b', letter: 'S' }, sles: { color: '#328142', letter: 'S' }, kali: { color: '#3474ae', letter: 'K' }, raspbian: { color: '#bd2857', letter: 'π' } };
    if (badges[kind]) return <svg viewBox="0 0 24 24"><rect x="1" y="1" width="22" height="22" rx="7" fill={badges[kind].color}/><text x="12" y="17.5" textAnchor="middle" fontFamily="system-ui, sans-serif" fontSize="17" fontWeight="650" fill="white">{badges[kind].letter}</text></svg>;
    return <svg viewBox="0 0 24 24"><ellipse cx="12" cy="13" rx="7" ry="9" fill="#222c39"/><ellipse cx="12" cy="15" rx="4.5" ry="6" fill="#f5f6f8"/><ellipse cx="9.7" cy="7.8" rx="1.7" ry="2.2" fill="white"/><ellipse cx="14.3" cy="7.8" rx="1.7" ry="2.2" fill="white"/><circle cx="10" cy="8" r=".7" fill="#222c39"/><circle cx="14" cy="8" r=".7" fill="#222c39"/><path d="m9 10 3-2 3 2-3 2zM3 20l6-2 1 4H3zm11 2 1-4 6 2v2z" fill="#e8ad35"/></svg>;
  })();
  return <span className="system-icon" role="img" aria-label={label} title={system ? `上次识别：${label}` : '系统尚未识别'} data-system={kind || 'unknown'} style={{ width: size, height: size }}>{mark}</span>;
}
