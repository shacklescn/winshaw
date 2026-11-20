import { Moon, Sun } from 'lucide-react';
import type { Settings } from '../../shared/types';
import { Button, Modal } from './ui';
import '../terminal-preferences.css';

interface TerminalPreferencesProps {
  settings: Settings;
  onSave: (patch: Partial<Settings>) => Promise<void>;
  onClose: () => void;
}

export function TerminalPreferences({ settings, onSave, onClose }: TerminalPreferencesProps) {
  return <Modal title="终端设置" onClose={onClose}>
    <div className="modal-body terminal-preferences">
      <section aria-labelledby="preferences-wheel">
        <h3 id="preferences-wheel">鼠标滚轮</h3>
        <p className="preferences-intro">在命令行中，上下滚动可查看之前的终端输出。</p>
        <div className="preferences-group">
          <label className="preferences-row" htmlFor="preferences-wheel-arrows">
            <span className="preferences-copy">
              <strong id="preferences-wheel-label">用滚轮发送上下方向键</strong>
              <small id="preferences-wheel-hint">仅用于未接管鼠标的全屏终端程序。</small>
            </span>
            <input className="preferences-toggle" id="preferences-wheel-arrows" type="checkbox"
              aria-labelledby="preferences-wheel-label" aria-describedby="preferences-wheel-hint"
              checked={settings.terminalWheelSendsArrows}
              onChange={event => void onSave({ terminalWheelSendsArrows: event.target.checked })}/>
          </label>
        </div>
      </section>
      <section aria-labelledby="preferences-appearance">
        <h3 id="preferences-appearance">显示</h3>
        <div className="preferences-group">
          <div className="preferences-row">
            <span id="preferences-theme-label">界面主题</span>
            <div role="group" aria-labelledby="preferences-theme-label" className="preferences-themes">
              <button type="button" aria-pressed={settings.theme === 'light'} onClick={() => void onSave({ theme: 'light' })}>
                <Sun size={14} aria-hidden="true"/>浅色
              </button>
              <button type="button" aria-pressed={settings.theme === 'dark'} onClick={() => void onSave({ theme: 'dark' })}>
                <Moon size={14} aria-hidden="true"/>深色
              </button>
            </div>
          </div>
          <div className="preferences-row">
            <div className="preferences-copy">
              <label htmlFor="preferences-font">终端字号</label>
              <small><kbd>⌃ Control</kbd> + 滚轮，或 <kbd>⌘ +</kbd> / <kbd>⌘ −</kbd></small>
            </div>
            <select id="preferences-font" value={settings.fontSize}
              onChange={event => void onSave({ fontSize: Number(event.target.value) })}>
              {Array.from({ length: 19 }, (_, i) => i + 10).map(size => <option key={size} value={size}>{size} px</option>)}
            </select>
          </div>
        </div>
      </section>
    </div>
    <footer className="modal-footer terminal-preferences-footer">
      <Button tone="primary" onClick={onClose}>完成</Button>
    </footer>
  </Modal>;
}
