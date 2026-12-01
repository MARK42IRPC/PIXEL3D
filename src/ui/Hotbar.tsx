import { editor } from '../editor/Editor';
import { useEditor } from './useEditor';

export function Hotbar() {
  const state = useEditor();
  return (
    <div className="hotbar" role="toolbar" aria-label="快捷栏">
      {state.hotbar.slots.map((materialId, index) => {
        const material = state.materials.find((item) => item.id === materialId);
        const active = state.hotbar.active === index;
        return (
          <button
            key={index}
            type="button"
            className={`hotbar-slot${active ? ' active' : ''}${material ? '' : ' empty'}`}
            onClick={() => editor.selectSlot(index)}
            title={material ? `${material.name}（按 ${index + 1} 选中）` : '空槽位'}
            aria-label={material ? `槽位 ${index + 1}: ${material.name}` : `空槽位 ${index + 1}`}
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
      <div className="hotbar-label">
        <span className="mono">{state.activeMaterial.name}</span>
        <span>E 材质库</span>
      </div>
    </div>
  );
}
