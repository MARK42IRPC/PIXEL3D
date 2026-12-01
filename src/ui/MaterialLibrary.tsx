import { useState, type CSSProperties } from 'react';
import {
  DEFAULT_RANDOMIZATION,
  EMISSIVE_INTENSITY_MAX,
  type MaterialRandomization,
} from '../core/materials';
import { editor } from '../editor/Editor';
import { useEditor } from './useEditor';

const RANDOM_FIELDS: Array<{
  key: keyof MaterialRandomization;
  label: string;
  description: string;
}> = [
  { key: 'hue', label: '色调', description: '沿色轮随机偏移' },
  { key: 'saturation', label: '饱和度', description: '颜色浓淡随机' },
  { key: 'value', label: '明度', description: '表面明暗随机' },
  { key: 'metallic', label: '金属度', description: '金属反射随机' },
  { key: 'roughness', label: '粗糙度', description: '高光锐利度随机' },
  { key: 'emissive', label: '自发光', description: '随机发光强度' },
  { key: 'subsurface', label: '次表面', description: '随机透光厚度' },
];

export function MaterialLibrary() {
  const state = useEditor();
  const [selectedId, setSelectedId] = useState(state.activeMaterial.id);
  const selected =
    state.materials.find((material) => material.id === selectedId) ?? state.activeMaterial;
  const usageById = state.materialCounts;

  return (
    <div className="panel-backdrop" onMouseDown={() => editor.setInventoryOpen(false)}>
      <div className="panel material-panel" onMouseDown={(event) => event.stopPropagation()}>
        <header className="panel-header">
          <div>
            <h2>材质库 / MATERIALS</h2>
            <p>快捷栏槽位引用材质；修改表面属性会同步到全部实例，随机化则按每个体素独立生成。</p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="关闭材质库"
            onClick={() => editor.setInventoryOpen(false)}
          >
            ✕
          </button>
        </header>

        <div className="panel-body material-workspace">
          <aside className="material-list">
            <div className="section-title">
              <span>材质列表 · {state.materials.length}</span>
              <button type="button" className="small-button accent" onClick={() => {
                const id = editor.addMaterial();
                if (id) setSelectedId(id);
              }}>
                + 新建材质
              </button>
            </div>
            <ul>
              {state.materials.map((material) => {
                const randomCount = RANDOM_FIELDS.filter(
                  (field) => material.randomization[field.key] > 0,
                ).length;
                return (
                  <li key={material.id}>
                    <button
                      type="button"
                      className={`material-row${material.id === selected.id ? ' selected' : ''}`}
                      onClick={() => setSelectedId(material.id)}
                    >
                      <span
                        className="material-swatch"
                        style={{
                          background: material.baseColor,
                          boxShadow: material.emissiveIntensity > 0
                            ? `0 0 14px ${material.emissive}`
                            : undefined,
                        }}
                      />
                      <span className="material-meta">
                        <span className="material-name">{material.name}</span>
                        <span className="material-sub mono">
                          #{material.id} · {usageById.get(material.id) ?? 0} 块
                        </span>
                      </span>
                      <span className="material-tags">
                        {material.metallic >= 0.5 && <span className="tag">金属</span>}
                        {material.emissiveIntensity > 0 && <span className="tag glow">发光</span>}
                        {randomCount > 0 && <span className="tag random">随机 {randomCount}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="material-list-note">
              <span className="mono">TIP</span>
              <span>滑杆 0% 时完全不随机；100% 时该属性在整个可用范围内随机。</span>
            </div>
          </aside>

          <MaterialEditor
            key={selected.id}
            material={selected}
            usage={usageById.get(selected.id) ?? 0}
          />
        </div>
      </div>
    </div>
  );
}

interface MaterialEditorProps {
  material: ReturnType<typeof useEditor>['activeMaterial'];
  usage: number;
}

function MaterialEditor({ material, usage }: MaterialEditorProps) {
  const state = useEditor();
  const slots = Array.from({ length: 9 }, (_, index) => index);
  const randomization = material.randomization ?? { ...DEFAULT_RANDOMIZATION };
  const randomCount = RANDOM_FIELDS.filter((field) => randomization[field.key] > 0).length;

  return (
    <section className="material-editor">
      <div className="material-hero">
        <div className="preview-card">
          <div className="preview-stage">
            <div
              className="preview-ball"
              style={{
                backgroundColor: material.baseColor,
                filter: [
                  material.emissiveIntensity > 0
                    ? `drop-shadow(0 0 ${20 + material.emissiveIntensity * 9}px ${material.emissive})`
                    : '',
                  `saturate(${1 + material.metallic * 0.2})`,
                ].filter(Boolean).join(' '),
              }}
            />
            <span className="preview-axis mono">PBR</span>
          </div>
          <div className="preview-meta mono">
            <span>metal {material.metallic.toFixed(2)}</span>
            <span>rough {material.roughness.toFixed(2)}</span>
            <span>{usage} 块使用</span>
          </div>
        </div>

        <div className="material-identity">
          <div className="section-title">
            <span>材质信息 · #{material.id}</span>
            <span className="mono">sRGB</span>
          </div>
          <label className="field">
            <span>名称</span>
            <input
              value={material.name}
              onChange={(event) => editor.updateMaterial(material.id, { name: event.target.value })}
            />
          </label>
          <div className="material-quickstats mono">
            <span><b>金属</b> {Math.round(material.metallic * 100)}%</span>
            <span><b>粗糙</b> {Math.round(material.roughness * 100)}%</span>
            <span><b>自发光</b> {material.emissiveIntensity.toFixed(1)}</span>
            <span><b>次表面</b> {Math.round(material.subsurface * 100)}%</span>
            <span className={randomCount > 0 ? 'active' : undefined}>
              <b>随机</b> {randomCount}/{RANDOM_FIELDS.length}
            </span>
          </div>
        </div>
      </div>

      <section className="editor-section">
        <div className="section-title">
          <span>表面 PBR</span>
          <span className="mono">BASE / METAL / ROUGH / EMISSION / SSS</span>
        </div>
        <div className="pbr-grid">
          <ColorField
            label="基础色"
            value={material.baseColor}
            onChange={(value) => editor.updateMaterial(material.id, { baseColor: value })}
          />
          <ColorField
            label="自发光颜色"
            value={material.emissive}
            onChange={(value) => editor.updateMaterial(material.id, { emissive: value })}
          />
          <SliderField
            label="金属度"
            value={material.metallic}
            onChange={(value) => editor.updateMaterial(material.id, { metallic: value })}
          />
          <SliderField
            label="粗糙度"
            value={material.roughness}
            onChange={(value) => editor.updateMaterial(material.id, { roughness: value })}
          />
          <SliderField
            label="发光强度"
            value={material.emissiveIntensity}
            max={EMISSIVE_INTENSITY_MAX}
            step={0.1}
            onChange={(value) => editor.updateMaterial(material.id, { emissiveIntensity: value })}
          />
          <SliderField
            label="次表面厚度"
            value={material.subsurface}
            onChange={(value) => editor.updateMaterial(material.id, { subsurface: value })}
          />
        </div>
      </section>

      <section className="editor-section randomization-section">
        <div className="section-title">
          <span>放置时随机化 · {randomCount}/{RANDOM_FIELDS.length}</span>
          <button
            type="button"
            className="text-button"
            disabled={randomCount === 0}
            onClick={() => editor.updateMaterial(material.id, {
              randomization: { ...DEFAULT_RANDOMIZATION },
            })}
          >
            全部归零
          </button>
        </div>
        <p className="section-note">
          按体素坐标稳定生成，保存并重新打开后外观不变。100% 表示该属性完全随机。
        </p>
        <div className="randomization-grid">
          {RANDOM_FIELDS.map((field) => (
            <RandomizationField
              key={field.key}
              field={field}
              value={randomization[field.key]}
              onChange={(value) => editor.updateMaterial(material.id, {
                randomization: { [field.key]: value },
              })}
            />
          ))}
        </div>
      </section>

      <section className="editor-section binding-section">
        <div className="section-title">
          <span>快捷栏绑定</span>
          <span className="mono">1–9</span>
        </div>
        <div className="bind-row">
          {slots.map((slot) => {
            const bound = state.hotbar.slots[slot];
            const isActive = state.hotbar.active === slot;
            return (
              <button
                key={slot}
                type="button"
                className={`bind-slot${isActive ? ' active' : ''}${bound === material.id ? ' current' : ''}`}
                onClick={() => editor.bindSlot(slot, material.id)}
                title={`绑定到槽位 ${slot + 1}`}
              >
                {slot + 1}
              </button>
            );
          })}
        </div>
        <div className="editor-actions">
          <button type="button" className="small-button" onClick={() => editor.copyMaterial(material.id)}>
            复制材质
          </button>
          <button
            type="button"
            className="small-button danger"
            disabled={usage > 0}
            title={usage > 0 ? '仍被体素引用，无法删除' : '删除材质'}
            onClick={() => editor.deleteMaterial(material.id)}
          >
            删除
          </button>
        </div>
      </section>

      <div className="usage-panel">
        <div className="usage-head">
          <span>应用统计</span>
          <span className="mono">{usage > 0 ? 'IN USE' : 'UNUSED'}</span>
        </div>
        <div className="usage-bars">
          {state.materials.map((item) => {
            const count = state.materialCounts.get(item.id) ?? 0;
            const max = Math.max(1, ...state.materialCounts.values());
            return (
              <div className="usage-row" key={item.id}>
                <span className="usage-name">{item.name}</span>
                <span className="usage-track">
                  <span
                    className={`usage-fill${item.id === material.id ? ' current' : ''}`}
                    style={{ width: `${(count / max) * 100}%` }}
                  />
                </span>
                <span className="usage-count mono">{count}</span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange(value: string): void }) {
  return (
    <label className="field color-field">
      <span>{label}</span>
      <span className="color-input">
        <input type="color" value={value} onChange={(event) => onChange(event.target.value)} />
        <code>{value}</code>
      </span>
    </label>
  );
}

function SliderField({
  label,
  value,
  onChange,
  max = 1,
  step = 0.01,
}: {
  label: string;
  value: number;
  onChange(value: number): void;
  max?: number;
  step?: number;
}) {
  return (
    <label className="field slider-field">
      <span className="slider-label">
        {label}
        <code>{value.toFixed(max > 1 ? 1 : 2)}</code>
      </span>
      <input
        type="range"
        min={0}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

function RandomizationField({
  field,
  value,
  onChange,
}: {
  field: (typeof RANDOM_FIELDS)[number];
  value: number;
  onChange(value: number): void;
}) {
  const percent = Math.round(value * 100);
  return (
    <label className={`random-card${percent > 0 ? ' active' : ''}`}>
      <span className="random-head">
        <span className="random-label">{field.label}</span>
        <strong className="random-value mono">{percent}%</strong>
      </span>
      <span className="random-description">{field.description}</span>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={percent}
        style={{ '--range-fill': `${percent}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.target.value) / 100)}
        aria-label={`${field.label}随机化比例`}
      />
    </label>
  );
}
