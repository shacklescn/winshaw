import { createRoot } from 'react-dom/client';
import '@xterm/xterm/css/xterm.css';
import './styles.css';
import './web.css';
import App from './App';
import { createWebBridge, type WebBridgeControl } from './web-api';
import { WebShell } from './components/WebOverlay';

let webControl: WebBridgeControl | undefined;
if (typeof window.winshaw === 'undefined') {
  document.documentElement.dataset.runtime = 'web';
  const bridge = createWebBridge();
  window.winshaw = bridge.api;
  webControl = bridge.control;
}

createRoot(document.getElementById('root')!).render(
  webControl ? <WebShell control={webControl} renderApp={onLogout => <App onLogout={onLogout} />} /> : <App />
);
