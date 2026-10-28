import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export function GroupPicker({ value, groups, onChange }: { value: string; groups: string[]; onChange: (value: string) => void }) {
  const id = useId();
  const listId = `${id}-groups`;
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const options = ['', ...new Set(groups.map(group => group.trim()).filter(Boolean))];
  const optionId = (index: number) => `${listId}-${index}`;
  const openList = () => { setActiveIndex(Math.max(0, options.indexOf(value))); setOpen(true); };
  const choose = (group: string) => { onChange(group); setOpen(false); input.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  useEffect(() => {
    if (open && activeIndex >= 0) document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, listId]);

  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) openList();
      else setActiveIndex(index => index < 0 ? (event.key === 'ArrowDown' ? 0 : options.length - 1) : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      if (activeIndex >= 0 && activeIndex < options.length) choose(options[activeIndex]);
      else setOpen(false);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault(); event.stopPropagation(); setOpen(false);
    } else if (event.key === 'Tab') setOpen(false);
  };

  return <div className="field group-picker" ref={root} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <label htmlFor={id}>分组</label>
    <div className="group-picker-control">
      <input id={id} ref={input} role="combobox" aria-label="分组" aria-expanded={open} aria-haspopup="listbox" aria-controls={listId} aria-autocomplete="none"
        aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined} autoComplete="off" spellCheck={false} maxLength={120} placeholder="未分组，或输入新分组名称"
        value={value} onClick={openList} onKeyDown={keyDown} onChange={event => { onChange(event.target.value); setActiveIndex(-1); }}/>
      <button type="button" aria-label="选择分组" aria-expanded={open} aria-controls={listId} onMouseDown={event => event.preventDefault()}
        onClick={() => { input.current?.focus(); if (open) setOpen(false); else openList(); }}><ChevronDown size={16}/></button>
    </div>
    {open && <div id={listId} role="listbox" aria-label="可选分组" className="group-picker-options">
      {options.map((group, index) => <div id={optionId(index)} key={group} role="option" aria-selected={group === value}
        className={`group-picker-option ${activeIndex === index ? 'active' : ''}`} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActiveIndex(index)} onClick={() => choose(group)}>
        <span>{group || (options.includes('未分组') ? '未分组（默认）' : '未分组')}</span>{group === value && <Check size={14}/>}
      </div>)}
    </div>}
    <small>选择已有分组，也可以直接输入新名称。</small>
  </div>;
}
