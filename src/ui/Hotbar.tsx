import { useState } from 'react';
import { editor } from '../editor/Editor';
import { useEditor } from './useEditor';
import { MARKER_TOOLS } from '../core/markers';
import { MARKER_TOOL_LABELS, ToolDiagram } from './BuildTools';

export const MATERIAL_DRAG_TYPE = 'application/x-pixel3d-material';

export function Hotbar({ bindMaterialId }: { bindMaterialId?: number } = {}) {
  const state = useEditor();
  const [dropSlot, setDropSlot] = useState<number | null>(null);
  const binding = bindMaterialId !== undefined;
  if (!binding && state.markerHotbar) {
    return (
      <div className="hotbar marker-hotbar" role="group" aria-label="标定工具快捷栏">
        {MARKER_TOOLS.map((tool, index) => (
          <button type="button" key={tool} className={`hotbar-slot${state.markerTool === tool ? ' active' : ''}`}
            aria-pressed={state.markerTool === tool} aria-label={MARKER_TOOL_LABELS[tool]} title={`${index + 1} · ${MARKER_TOOL_LABELS[tool]}`}
            onClick={() => editor.selectMarkerSlot(index)}>
            <ToolDiagram kind={tool} />
            <span className="slot-key">{index + 1}</span>
          </button>
        ))}
      </div>
    );
  }
  return (
    <div className={`hotbar${binding ? ' menu-hotbar' : ''}`} role="group" aria-label={binding ? '绑定到快捷栏' : '快捷栏'}>
      {state.hotbar.slots.map((materialId, index) => {
        const material = state.materials.find((item) => item.id === materialId);
        const active = state.hotbar.active === index;
        const bound = binding && materialId === bindMaterialId;
        const description = material ? `槽位 ${index + 1}: ${material.name}` : `空槽位 ${index + 1}`;
        return (
          <button
            key={index}
            type="button"
            className={`hotbar-slot${active ? ' active' : ''}${material ? '' : ' empty'}${dropSlot === index ? ' drop-target' : ''}${bound ? ' material-bound' : ''}`}
            onClick={() => binding ? editor.bindSlot(index, bindMaterialId) : editor.selectSlot(index)}
            onDragOver={binding ? (event) => {
              if (!event.dataTransfer.types.includes(MATERIAL_DRAG_TYPE)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
              setDropSlot(index);
            } : undefined}
            onDragLeave={binding ? (event) => {
              if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                setDropSlot(null);
              }
            } : undefined}
            onDrop={binding ? (event) => {
              if (!event.dataTransfer.types.includes(MATERIAL_DRAG_TYPE)) return;
              event.preventDefault();
              setDropSlot(null);
              const value = event.dataTransfer.getData(MATERIAL_DRAG_TYPE);
              const id = Number(value);
              if (value && Number.isSafeInteger(id)) editor.bindSlot(index, id);
            } : undefined}
            title={binding ? `绑定所选材质到槽位 ${index + 1}` : material ? `${material.name}（按 ${index + 1} 选中）` : '空槽位'}
            aria-label={binding ? `绑定所选材质到${description}` : description}
            aria-pressed={binding ? bound : active}
          >
            {material ? (
              <span
                className="swatch"
                style={{
                  background: material.baseColor,
                  boxShadow: material.emissiveIntensity > 0
                    ? `0 0 14px ${material.emissive}`
                    : undefined,
                }}
              />
            ) : (
              <span className="swatch-empty">+</span>
            )}
            <span className="slot-key">{index + 1}</span>
          </button>
        );
      })}
      {!binding && (
        <div className="hotbar-label">
          <span className="mono">{state.activeMaterial.name}</span>
          <span>E 菜单</span>
        </div>
      )}
    </div>
  );
}
