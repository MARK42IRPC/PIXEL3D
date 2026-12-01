import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import './styles.css';
import { editor } from './editor/Editor';

declare global {
  interface Window { __pixel3d?: typeof editor }
}

window.__pixel3d = editor;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
