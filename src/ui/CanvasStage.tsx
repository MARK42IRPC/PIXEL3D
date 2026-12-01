import { useEffect, useRef } from 'react';
import { editor } from '../editor/Editor';

export function CanvasStage() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ref.current) return;
    editor.mount(ref.current);
    return () => editor.unmount();
  }, []);

  return <div className="canvas-stage" ref={ref} />;
}
