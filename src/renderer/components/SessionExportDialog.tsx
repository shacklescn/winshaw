import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Folder } from 'lucide-react';
import type { ExportSessionSelection, Session } from '../../shared/types';
import { Button, ErrorMessage, Modal, errorText } from './ui';
import '../session-export.css';

interface Props {
  groups: string[];
  sessions: Session[];
  onExport: (selection: ExportSessionSelection) => Promise<boolean>;
  onClose: () => void;
}

function updateSet(values: Set<string>, keys: string[], checked: boolean) {
  const next = new Set(values);
  for (const key of keys) {
    if (checked) next.add(key);
    else next.delete(key);
  }
  return next;
}

export function SessionExportDialog({ groups, sessions, onExport, onClose }: Props) {
  // Track concrete IDs even for a whole-group click. Later additions are never implicitly selected.
  const [selected, setSelected] = useState(new Set<string>());
  const [emptyGroups, setEmptyGroups] = useState(new Set<string>());
  const byGroup = useMemo(() => {
    const result = new Map<string, Session[]>(groups.map(group => [group, []]));
    for (const session of sessions) {
      const bucket = result.get(session.group);
      if (bucket) bucket.push(session);
      else result.set(session.group, [session]);
    }
    return result;
  }, [groups, sessions]);
  const [collapsed, setCollapsed] = useState(() => sessions.length > 24 ? new Set(byGroup.keys()) : new Set<string>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selectedSessions = sessions.filter(session => selected.has(session.id));
  const selectedEmptyGroups = [...emptyGroups].filter(group => group && byGroup.get(group)?.length === 0);
  const selectedGroupCount = new Set([...selectedEmptyGroups, ...selectedSessions.map(session => session.group)]).size;
  const missingLinks = selectedSessions.filter(session => session.jumpSessionId && !selected.has(session.jumpSessionId));
  const byId = useMemo(() => new Map(sessions.map(session => [session.id, session])), [sessions]);
  const missingIds = new Set(missingLinks.map(session => session.jumpSessionId!));
  const availableJumps = [...missingIds].filter(id => byId.has(id));
  const changeSessions = (ids: string[], checked: boolean) => {
    setError('');
    setSelected(previous => updateSet(previous, ids, checked));
  };
  const selectAll = (checked: boolean) => {
    setError('');
    setSelected(new Set(checked ? sessions.map(session => session.id) : []));
    setEmptyGroups(new Set(checked ? [...byGroup].filter(([group, members]) => group && !members.length).map(([group]) => group) : []));
  };
  const save = async () => {
    if (busy || !selectedGroupCount) return;
    setBusy(true);
    setError('');
    try {
      const saved = await onExport({
        sessionIds: selectedSessions.map(session => session.id),
        groups: selectedEmptyGroups,
        ...(missingLinks.length ? { omitUnselectedJumpLinks: true } : {})
      });
      if (saved) onClose();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };
  return <Modal title="导出会话" onClose={() => { if (!busy) onClose(); }}>
    <div className="modal-body session-export">
      <div className="export-actions">
        <span>选择要导出的分组或会话</span>
        <button type="button" disabled={busy || !byGroup.size} onClick={() => selectAll(true)}>全选</button>
        <button type="button" disabled={busy || !selectedGroupCount} onClick={() => selectAll(false)}>清空</button>
      </div>
      <div className="export-tree" role="group" aria-label="会话与分组">
        {!byGroup.size && <p className="muted">还没有可导出的分组或会话。</p>}
        {[...byGroup].map(([group, members]) => {
          const name = group || (byGroup.has('未分组') ? '未分组（默认）' : '未分组');
          const selectedCount = members.reduce((count, session) => count + Number(selected.has(session.id)), 0);
          const checked = members.length > 0 ? selectedCount === members.length : emptyGroups.has(group);
          const expanded = !collapsed.has(group);
          return <div className="export-group" key={group}>
            <div className="export-group-row">
              {members.length > 0 ? <button type="button" className="export-expand" aria-label={`${expanded ? '收起' : '展开'} ${name}`}
                aria-expanded={expanded} disabled={busy} onClick={() => setCollapsed(previous => updateSet(previous, [group], expanded))}>
                {expanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
              </button> : <span className="export-expand" aria-hidden="true"/>}
              <label>
                <input type="checkbox" aria-label={`分组 ${name}`} disabled={busy} checked={checked}
                  ref={input => { if (input) input.indeterminate = selectedCount > 0 && !checked; }}
                  onChange={event => {
                    const next = event.target.checked;
                    if (members.length) changeSessions(members.map(session => session.id), next);
                    else { setError(''); setEmptyGroups(previous => updateSet(previous, [group], next)); }
                  }}/>
                <Folder size={15} aria-hidden="true"/><strong title={name}>{name}</strong>
                <small>{members.length ? `${selectedCount}/${members.length}` : '空组'}</small>
              </label>
            </div>
            {expanded && members.map(session => <label className="export-session-row" key={session.id}>
              <input type="checkbox" aria-label={`会话 ${session.name}`} checked={selected.has(session.id)} disabled={busy}
                onChange={event => changeSessions([session.id], event.target.checked)}/>
              <span title={session.name}>{session.name}</span>
              <small title={`${session.username}@${session.host}:${session.port}`}>{session.username}@{session.host}:{session.port}</small>
            </label>)}
          </div>;
        })}
      </div>
      {missingLinks.length > 0 && <div className="export-jumps">
        <strong>部分会话使用了未选中的跳板</strong>
        <ul>{missingLinks.map(session => <li key={session.id}>{session.name} → {byId.get(session.jumpSessionId!)?.name || '已移除的跳板'}</li>)}</ul>
        <p>选择「仅导出所选」会移除导出副本中的这些跳板关联。</p>
        {availableJumps.length > 0 && <button type="button" disabled={busy} onClick={() => changeSessions(availableJumps, true)}>选中所需跳板</button>}
      </div>}
      <ErrorMessage error={error}/>
    </div>
    <footer className="modal-footer export-footer">
      <span role="status">已选 {selectedGroupCount} 组 · {selectedSessions.length} 个会话</span>
      <Button disabled={busy} onClick={onClose}>取消</Button>
      <Button disabled={busy || !selectedGroupCount} tone="primary" onClick={() => void save()}>
        {missingLinks.length ? '仅导出所选' : '导出…'}
      </Button>
    </footer>
  </Modal>;
}
