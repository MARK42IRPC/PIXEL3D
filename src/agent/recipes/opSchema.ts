import { MIRROR_FACINGS, isMarkerAnchor, isMarkerCell, isMarkerRotation } from '../../core/markers';
import { boxFrom, boxVolume, normalizeBox } from '../geometry';
import { MAX_KERNEL_RADIUS, MAX_OFFSET_DISTANCE, OFFSET_DIRECTIONS } from '../../core/randomPlacement';
import type { Op } from '../ops';
import { CURVE_MAX_POINTS, CURVE_MAX_RADIUS, CURVE_MODES, CURVE_RADIUS_INTERPOLATIONS, CURVE_SECTIONS } from '../../core/curve';

import { TRIANGLE_MAX_THICKNESS } from '../../core/triangle';

export const MAX_OPS = 256;
export const MAX_BATCH_WORK = 10_000_000;
const MAX_OP_WORK = 2_000_000;

export type ParameterSchema =
  | { type: 'number' | 'integer'; minimum: number; maximum: number }
  | { type: 'boolean' | 'string'; minLength?: number; maxLength?: number }
  | { enum: readonly unknown[] }
  | { type: 'array'; minItems: number; maxItems: number; items: ParameterSchema }
  | { type: 'object'; required: string[]; properties: Record<string, ParameterSchema>; additionalProperties: false }
  | { anyOf: ParameterSchema[] }
  | { type: 'integer'; description: string };
type Check = ((value: unknown, path: string) => void) & { schema: ParameterSchema };
type Fields = Record<string, Check>;
const fail = (path: string, message: string): never => { throw new Error(`${path}: ${message}`); };
const check = (schema: ParameterSchema, validate: (value: unknown, path: string) => void): Check => Object.assign(validate, { schema });
const number = (min: number, max: number, integer = false): Check => check({ type: integer ? 'integer' : 'number', minimum: min, maximum: max }, (value, path) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    fail(path, `需要 ${min} 至 ${max} 之间的${integer ? '整数' : '有限数'}`);
  }
});
const int = (min: number, max: number) => number(min, max, true);
const coord = int(-1_000_000, 1_000_000);
const unit = number(0, 1);
const bool = check({ type: 'boolean' }, (value, path) => { if (typeof value !== 'boolean') fail(path, '需要布尔值'); });
const text = (max: number): Check => check({ type: 'string', minLength: 1, maxLength: max }, (value, path) => {
  if (typeof value !== 'string' || value.length > max || !value.trim()) fail(path, `需要 1–${max} 字符的字符串`);
});
const mat = text(64);
const seedNumber = int(-2147483648, 4294967295);
const seedText = text(128);
const seed = check({ anyOf: [seedNumber.schema, seedText.schema] }, (value, path) => typeof value === 'number' ? seedNumber(value, path) : seedText(value, path));
const choice = (...values: unknown[]): Check => check({ enum: values }, (value, path) => { if (!values.includes(value)) fail(path, `允许值：${values.join(', ')}`); });
const list = (item: Check, min: number, max = min): Check => check({ type: 'array', items: item.schema, minItems: min, maxItems: max }, (value, path) => {
  if (!Array.isArray(value) || value.length < min || value.length > max) return fail(path, `需要 ${min === max ? min : `${min}–${max}`} 项的数组`);
  for (let i = 0; i < value.length; i++) item(value[i], `${path}[${i}]`);
});
function object(value: unknown, path: string, required: Fields, optional: Fields = {}): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(path, '需要对象');
  const record = value as Record<string, unknown>;
  for (const [key, check] of Object.entries(required)) {
    if (!Object.hasOwn(record, key)) fail(`${path}.${key}`, '缺少必填字段');
    check(record[key], `${path}.${key}`);
  }
  for (const key of Object.keys(record)) {
    if (Object.hasOwn(required, key)) continue;
    if (!Object.hasOwn(optional, key)) fail(path, `未知字段 ${key.slice(0, 64)}`);
    optional[key](record[key], `${path}.${key}`);
  }
}
const objectSchema = (required: Fields, optional: Fields = {}): Extract<ParameterSchema, { type: 'object' }> => ({
  type: 'object', required: Object.keys(required), additionalProperties: false,
  properties: Object.fromEntries(Object.entries({ ...required, ...optional }).map(([key, field]) => [key, field.schema])),
});
const obj = (required: Fields, optional?: Fields): Check => check(objectSchema(required, optional), (value, path) => object(value, path, required, optional));
const xyz = list(coord, 3);
const safeInteger = int(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
const markerCell = list(safeInteger, 3);
const forward = check(list(int(-1, 1), 3).schema, (value, path) => {
  if (!isMarkerCell(value) || value.reduce((sum, axis) => sum + Math.abs(axis), 0) !== 1) fail(path, '需要带符号的单位坐标轴');
});
const rotation = check(list(number(-Number.MAX_VALUE, Number.MAX_VALUE), 3).schema, (value, path) => {
  if (!isMarkerRotation(value)) fail(path, '需要 3 个有限的 XYZ 角度（度）');
});
const anchor = check(list(int(-1, 1), 3).schema, (value, path) => {
  if (!isMarkerAnchor(value)) fail(path, '需要 3 个锚点分量（-1、0 或 1）');
});
const markerProps = { name: text(64), rotation, anchor };
const projectSettings = {
  voxelSizeMm: number(Number.MIN_VALUE, 100), connectivity: choice('faces', 'edges', 'floating'),
  symmetryMode: choice('odd', 'even'), originMode: choice('odd', 'even'),
  mirrorFacing: choice(...MIRROR_FACINGS),
};
const xz = list(coord, 2);
const box = list(coord, 6);
const local = list(int(-256, 512), 2);
const at = { x: coord, z: coord };
const prop = { y: coord, seed };
const mode = choice('replace', 'fill');
const paint = { protect: bool, mode };
const protect = { protect: bool };
const axis = choice(0, 1, 2);
const positive = (max: number) => number(0.1, max);
const pondShape = obj({ cx: int(-256, 512), cz: int(-256, 512), radius: positive(256) }, { stretch: number(0.2, 5), wiggle: unit, depth: int(1, 16) });
const optionalPond = check({ anyOf: [{ enum: [false] }, pondShape.schema] }, (v, p) => { if (v !== false) pondShape(v, p); });
const rotationAxis = choice('x', 'y', 'z');
const landscape = obj({}, {
  size: list(int(1, 256), 2), base: coord, seed, amplitude: number(0, 24), pond: optionalPond,
  waterDepth: int(1, 16), relief: bool, round: int(0, 128),
  plinth: obj({ height: int(1, 30) }, { margin: int(0, 128) }),
  mesas: list(obj({ x: int(-256, 512), z: int(-256, 512), radius: positive(128), height: int(-24, 32) }), 0, 12),
  paths: list(obj({ from: local, to: local, width: positive(12), bend: number(-64, 64), mat }), 0, 12),
  streams: list(obj({ from: local, to: local, width: positive(8), depth: int(1, 16) }), 0, 8),
});
const schemas: Record<Op['op'], [Fields, Fields?]> = {
  box: [{ a: xyz, b: xyz, mat }, { ...paint, hollow: bool }],
  wedge: [{ a: xyz, b: xyz, facing: choice('+x', '-x', '+z', '-z'), mat }, { ...paint, invert: bool }],
  ellipsoid: [{ center: xyz, radii: list(positive(96), 3), mat }, { ...paint, hollow: bool, noise: unit, noiseScale: number(0.1, 1000), seed: int(-2147483648, 4294967295) }],
  cylinder: [{ base: xyz, radius: positive(96), height: int(1, 512), mat }, { ...paint, axis, topRadius: number(0, 96), innerRadius: number(0, 96), noise: unit, seed: int(-2147483648, 4294967295) }],
  line: [{ from: xyz, to: xyz, radius: number(0, 24), mat }, paint],
  curve: [{ type: choice(...CURVE_MODES), points: list(xyz, 2, CURVE_MAX_POINTS), radius: int(0, CURVE_MAX_RADIUS) },
    { ...protect, closed: bool, mat, mode: choice('replace', 'fill', 'place', 'clear'), endRadius: int(0, CURVE_MAX_RADIUS),
       interpolation: choice(...CURVE_RADIUS_INTERPOLATIONS), section: choice(...CURVE_SECTIONS), aspect: number(0.25, 2) }],
  triangle: [{ points: list(xyz, 3) }, { ...protect, thickness: int(1, TRIANGLE_MAX_THICKNESS), mat, mode: choice('replace', 'fill', 'clear') }],
  rotate: [{ box, axis: rotationAxis, pivot: xyz, turns: int(0, 3) }, protect],
  radialArray: [{ box, axis: rotationAxis, pivot: xyz, count: int(1, 64) },
    { ...protect, sweep: number(-360, 360), collision: choice('skip', 'replace', 'error') }],
  disc: [{ center: xyz, radius: number(0, 128), mat }, { ...paint, axis, innerRadius: number(0, 128), edgeNoise: number(0, 8), seed: int(-2147483648, 4294967295) }],
  clear: [{ box }, protect], flatten: [{ box, height: coord }, { ...protect, mat }],
  mirror: [{ box, axis: choice('x', 'z') }, protect],
  repaint: [{ box, mat }, { ...protect, from: mat }],
  copy: [{ box, offset: xyz }, { ...protect, count: int(1, 64) }], move: [{ box, offset: xyz }, protect],
  setProjectSettings: [{}, projectSettings],
  setOrigin: [{ cell: markerCell }], clearOrigin: [{}],
  setMirrorOrigin: [{ cell: markerCell }, { forward }], clearMirrorOrigin: [{}],
  placeEmpty: [{ cell: markerCell }, { ...markerProps, forward }],
  editEmpty: [{ cell: markerCell }, markerProps], removeEmpty: [{ cell: markerCell }],
  landscape: [{}, { params: landscape, origin: xyz, clip: box }],
  pond: [{}, { params: obj({}, { depth: int(1, 16), refill: bool, seed }) }],
  tree: [{ params: obj(at, { ...prop, height: int(3, 72), trunkRadius: positive(5), crown: positive(24), primaries: int(2, 8), airiness: unit,
    barkMaterials: list(mat, 3), leafMaterials: list(mat, 4), splitAt: int(1, 72), lean: number(-0.65, 0.65), fill: unit,
    foliageOffset: obj({ kernelRadius: int(0, MAX_KERNEL_RADIUS), distance: int(0, MAX_OFFSET_DISTANCE), probability: int(0, 100), direction: choice(null, ...OFFSET_DIRECTIONS) }) }) }],
  bloom: [{ params: obj(at, { ...prop, stem: int(2, 16), radius: number(1.8, 16), layers: int(1, 3), petalScale: positive(2),
    materials: obj({}, { petal: mat, petalLight: mat, petalDeep: mat, core: mat, stem: mat }) }) }],
  pad: [{ params: obj(at, { ...prop, radius: number(1.6, 24), notchAngle: number(0, 6.28), cup: number(0, 1), material: mat, darkMaterial: mat, stem: bool }) }],
  lilyCluster: [{ params: obj(at, { ...prop, spread: positive(64), count: int(1, 32), minRadius: number(1.6, 16), maxRadius: number(1.6, 16) }) }],
  rock: [{ params: obj(at, { ...prop, radius: positive(24), height: positive(24), material: mat, mossMaterial: mat, moss: unit, noiseScale: number(0.1, 1000) }) }],
  reeds: [{ params: obj(at, { ...prop, radius: positive(48), count: int(1, 200), minHeight: int(1, 32), maxHeight: int(1, 32), width: int(1, 3) }) }],
  bush: [{ params: obj(at, { ...prop, radius: positive(20), height: positive(20), material: mat, berries: int(0, 32), berryMaterial: mat }) }],
  flowers: [{ params: obj({ box }, { seed, colors: list(mat, 1, 16), count: int(1, 1000), height: list(int(1, 16), 2) }) }],
  mushroom: [{ params: obj(at, { ...prop, capRadius: positive(16), capMaterial: mat, stemMaterial: mat }) }],
  path: [{ params: obj({ from: xz, to: xz }, { seed, width: number(1, 24), bend: number(-64, 64), material: mat, belowMaterial: mat }) }],
};

const captureFields = { capture: bool, captureLabel: text(100) };

/** The same fields used by validation, including nested recipe params and common capture options. */
export function describeOpParameters(name: Op['op']) {
  const [required, optional] = schemas[name];
  return objectSchema({ op: choice(name), ...required }, { ...optional, ...captureFields });
}

const span = (a: readonly number[], b: readonly number[]) => a.reduce((total, v, i) => total + Math.abs(v - b[i]), 0);
const side = (r: number) => 2 * Math.ceil(r) + 1;
function work(op: Op, terrainArea: number): number {
  switch (op.op) {
    case 'box': case 'wedge': return boxVolume(normalizeBox(op.a, op.b));
    case 'clear': case 'flatten': case 'mirror': case 'repaint': return boxVolume(boxFrom(op.box));
    case 'copy': return (2 + (op.count ?? 1)) * boxVolume(boxFrom(op.box));
    case 'move': return 3 * boxVolume(boxFrom(op.box));
    case 'setProjectSettings': case 'setOrigin': case 'clearOrigin': case 'setMirrorOrigin': case 'clearMirrorOrigin':
    case 'placeEmpty': case 'editEmpty': case 'removeEmpty': return 1;
    case 'line': return (span(op.from, op.to) + 1) * side(Math.max(op.radius, 0.5)) ** 3;
    case 'curve': {
      // The core rasterizer separately limits line steps, subdivisions, stamp visits and output cells.
      // Charge its worst case for adaptive cubic subdivision; cheaply bound linear rasterization.
      if (op.type !== 'linear' || op.endRadius !== undefined || op.section !== undefined) return 300_000;
      const steps = op.points.slice(1).reduce((sum, point, i) => sum + span(point, op.points[i]) + 1, 1)
        + (op.closed ? span(op.points[0], op.points[op.points.length - 1]) + 1 : 0);
      return Math.min(300_000, steps * (side(op.radius) ** 3 + 2));
    }
    case 'triangle': {
      const thickness = op.thickness ?? 1;
      const spans = [0, 1, 2].map((axis) => {
        const values = op.points.map((p) => p[axis]);
        return Math.max(...values) - Math.min(...values) + thickness + 2;
      }).sort((a, b) => b - a);
      return Math.min(350_001, spans[0] * spans[1] * Math.ceil(2 * thickness + 5));
    }
    case 'rotate': return 4 * boxVolume(boxFrom(op.box));
    case 'radialArray': return (2 * op.count + 1) * boxVolume(boxFrom(op.box));
    case 'ellipsoid': return op.radii.reduce((n, r) => n * side(r * (1 + (op.noise ?? 0))), 1);
    case 'cylinder': return op.height * side(1 + Math.max(op.radius, op.topRadius ?? 0)) ** 2;
    case 'disc': return side(op.radius + (op.edgeNoise ?? 0)) ** 2;
    case 'landscape': {
      const p = op.params ?? {};
      const [w, d] = p.size ?? [128, 128];
      const pathWork = [...(p.paths ?? []), ...(p.streams ?? [])].reduce((n, s) => n + (3 * span(s.from, s.to) + 200) * side(s.width + 1) ** 2, 0);
      return w * d * (18 + (p.mesas?.length ?? 0) + (p.waterDepth ?? Math.max(p.pond ? p.pond.depth ?? 6 : 0, ...(p.streams ?? []).map((stream) => stream.depth)))) + pathWork;
    }
    case 'pond': return 20 * terrainArea;
    case 'tree': return 45_000 + (op.params.primaries ?? 4) * side((op.params.crown ?? 13) * 0.9) ** 3;
    case 'rock': return side((op.params.radius ?? 3) * 1.96) ** 2 * side((op.params.height ?? (op.params.radius ?? 3) * 0.8) * 1.7);
    case 'bush': return side((op.params.radius ?? 3.4) * 2) ** 2 * side((op.params.height ?? (op.params.radius ?? 3.4) * 0.8) * 2);
    case 'flowers': return (op.params.count ?? 40) * 900;
    case 'path': return (3 * span(op.params.from, op.params.to) + 200) * side((op.params.width ?? 3) / 2 + 1) ** 2;
    case 'lilyCluster': return (op.params.count ?? 5) * (side((op.params.maxRadius ?? 4.8) + 1) ** 2 + (op.params.count ?? 5) * 9);
    default: return 30_000;
  }
}

export function validateOp(value: unknown, terrainArea = 0): { op: Op; work: number } {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'op')) return fail('op', '缺少操作名');
  const name = (value as { op: unknown }).op;
  if (typeof name !== 'string' || !Object.hasOwn(schemas, name)) return fail('op', '未知操作名');
  const [required, optional] = schemas[name as Op['op']];
  object(value, name, { op: choice(name), ...required }, { ...optional, ...captureFields });
  const op = value as Op;
  if (op.op === 'curve') {
    if (op.closed && op.endRadius !== undefined) fail('curve.endRadius', '变半径与闭合互斥');
    if (op.interpolation !== undefined && op.endRadius === undefined) fail('curve.interpolation', '需要同时提供 endRadius');
    if (op.aspect !== undefined && op.section !== 'rectangle' && op.section !== 'ellipse') fail('curve.aspect', '仅矩形或椭圆截面可指定轴比');
    if (op.mode !== 'clear' && op.mat === undefined) fail('curve.mat', '放置曲线时需要材质（清除请用 mode:clear）');
    if (op.mode !== 'clear' && op.mat === 'air') fail('curve.mat', '清除请用 mode:clear');
    if (op.mode === 'clear' && op.mat !== undefined && op.mat !== 'air') fail('curve.mat', '清除模式不使用材质');
  }
  if (op.op === 'triangle') {
    if (op.mode === 'clear' && op.mat !== undefined) fail('triangle.mat', '清除模式不使用材质');
    if (op.mode !== 'clear' && (op.mat === undefined || op.mat === 'air')) fail('triangle.mat', '放置三角面需要非空气材质');
  }
  if (op.op === 'radialArray' && op.sweep === 0 && op.count > 1) fail('radialArray.sweep', '多件阵列的扫掠角不能为零');
  if (op.op === 'editEmpty' && op.name === undefined && op.rotation === undefined && op.anchor === undefined) fail('editEmpty', '需要 name、rotation 或 anchor');
  if (op.op === 'setProjectSettings' && Object.keys(projectSettings).every((key) => !Object.hasOwn(op, key))) {
    fail('setProjectSettings', '需要至少一项工程设置');
  }
  if (op.op === 'cylinder' && op.innerRadius !== undefined && op.innerRadius >= op.radius) fail('cylinder.innerRadius', '必须小于 radius');
  if (op.op === 'disc' && op.innerRadius !== undefined && op.innerRadius >= op.radius) fail('disc.innerRadius', '必须小于 radius');
  if (op.op === 'tree' && op.params.splitAt !== undefined && op.params.splitAt >= (op.params.height ?? 30)) fail('tree.params.splitAt', '必须小于 height');
  if (op.op === 'reeds' && (op.params.minHeight ?? 3) > (op.params.maxHeight ?? 8)) fail('reeds.params', 'minHeight 不能大于 maxHeight');
  if (op.op === 'lilyCluster' && (op.params.minRadius ?? 2.6) > (op.params.maxRadius ?? 4.8)) fail('lilyCluster.params', 'minRadius 不能大于 maxRadius');
  if (op.op === 'flowers' && op.params.height && op.params.height[0] > op.params.height[1]) fail('flowers.params.height', '下限不能大于上限');
  if (op.op === 'landscape' && (op.params?.round ?? 0) > Math.min(...(op.params?.size ?? [128, 128])) / 2) fail('landscape.params.round', '不能超过较短边的一半');
  const cost = work(op, terrainArea);
  if (cost > MAX_OP_WORK) fail(name, '预计计算量超过单操作上限，请缩小范围');
  return { op, work: cost };
}
