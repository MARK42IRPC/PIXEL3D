import { useSyncExternalStore } from 'react';
import { editor, type EditorSnapshot } from '../editor/Editor';

export function useEditor(): EditorSnapshot {
  return useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);
}
