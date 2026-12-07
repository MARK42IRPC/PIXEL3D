import { useEffect, useId, useRef, useState } from 'react';
import type { EmptyMarker, MarkerCell } from '../core/markers';
import { editor } from '../editor/Editor';

export function EmptyMarkerDialog({ marker, onClose }: { marker: EmptyMarker; onClose(): void }) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(marker.name);
  const [degrees, setDegrees] = useState(() => (marker.rotation ?? [0, 0, 0]).map(String));
  const [anchor, setAnchor] = useState<MarkerCell>(() => marker.anchor ?? [0, 0, 0]);
  const anchorKind = ['中心', '面', '棱', '角'][anchor.filter((offset) => offset !== 0).length];
  const [error, setError] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    nameInput.current?.focus();
    nameInput.current?.select();
    return () => element.close();
  }, []);
  return (
    <dialog className="panel empty-marker-dialog" ref={dialog} aria-labelledby={title} onCancel={(event) => {
      event.preventDefault();
      onClose();
    }}>
      <header className="panel-header">
        <div><h2 id={title}>编辑空物体</h2><p className="mono">{marker.cell.join(', ')}</p></div>
        <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}>×</button>
      </header>
      <form onSubmit={(event) => {
        event.preventDefault();
        const rotation = degrees.map(Number) as MarkerCell;
        if (!editor.updateEmptyMarker(marker.cell, { name, rotation, anchor })) {
          setError(true);
          return;
        }
        onClose();
      }}>
        <div className="empty-marker-fields">
          <label className="field"><span>名称</span><input ref={nameInput} value={name} required maxLength={64} onChange={(event) => {
            setName(event.target.value);
            setError(false);
          }} /></label>
          <fieldset>
            <legend>局部旋转（度）</legend>
            <div className="empty-marker-axes">
              {['X', 'Y', 'Z'].map((axis, index) => (
                <label className="field" key={axis}><span>{axis}</span>
                  <input type="number" step="any" required value={degrees[index]} onChange={(event) => {
                    setDegrees(degrees.map((value, i) => i === index ? event.target.value : value));
                    setError(false);
                  }} />
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend>锚点 · {anchorKind}</legend>
            <div className="empty-marker-axes">
              {['X', 'Y', 'Z'].map((axis, index) => (
                <label className="field" key={axis}><span>{axis} 轴偏移</span>
                  <select className="settings-select" value={anchor[index]} onChange={(event) => {
                    const next: MarkerCell = [...anchor];
                    next[index] = Number(event.target.value);
                    setAnchor(next);
                    setError(false);
                  }}>
                    <option value={-1}>负向</option>
                    <option value={0}>居中</option>
                    <option value={1}>正向</option>
                  </select>
                </label>
              ))}
            </div>
          </fieldset>
          {error && <p role="alert" className="empty-marker-error">无法保存。请检查名称是否为空或重复，以及角度是否有效。</p>}
        </div>
        <footer className="panel-footer">
          <button type="button" className="small-button" onClick={onClose}>取消</button>
          <button type="submit" className="small-button accent">保存</button>
        </footer>
      </form>
    </dialog>
  );
}
