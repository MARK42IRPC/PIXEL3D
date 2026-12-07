import { hexToLinear } from '../color';
import { materialHasRandomization } from '../materials';
import { getEmptyMarkerPosition, getExportOrigin, resolveMarkerQuaternion } from '../markers';
import type { ProjectData } from '../serialize';
import { meshWorld } from '../mesher';
import { encodePng } from './png';
import { assertMarkerExportIsland } from './splitIslands';
import {
  bakeRaytracedSurface,
  type BakedSurface,
  type BakedTexture,
} from '../../render/raytrace/bake';
import type { EncodedBakedImages, EncodedTextureImage } from './textureEncoding';

interface GltfBufferView {
  buffer: number;
  byteOffset: number;
  byteLength: number;
  target?: number;
  byteStride?: number;
}

interface GltfAccessor {
  bufferView: number;
  componentType: number;
  count: number;
  type: string;
  min?: number[];
  max?: number[];
  normalized?: boolean;
}

interface GltfMaterial {
  name: string;
  pbrMetallicRoughness: {
    baseColorFactor: number[];
    baseColorTexture?: { index: number };
    metallicFactor: number;
    roughnessFactor: number;
    metallicRoughnessTexture?: { index: number };
  };
  normalTexture?: { index: number };
  emissiveFactor: number[];
  emissiveTexture?: { index: number };
  extensions?: {
    KHR_materials_emissive_strength?: { emissiveStrength: number };
    KHR_materials_volume?: {
      thicknessFactor: number;
      thicknessTexture?: { index: number };
      attenuationDistance?: number;
      attenuationColor?: number[];
    };
    KHR_materials_diffuse_transmission?: {
      diffuseTransmissionFactor: number;
      diffuseTransmissionTexture?: { index: number };
      diffuseTransmissionColorFactor?: number[];
    };
  };
  doubleSided?: boolean;
}

export interface GlbExportOptions {
  /** A raytraced atlas produced by bakeRaytracedSurface(). */
  baked?: BakedSurface;
  /** Atlas resolution used when placement randomization needs per-face maps. */
  surfaceResolution?: number;
  /** Pre-encoded atlases, normally produced by encodeBakedImages(). */
  encodedImages?: EncodedBakedImages;
}

const FLOAT = 5126;
const UNSIGNED_INT = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

/**
 * Writes a self-contained GLB with PBR factors and vertex AO. Baked exports
 * share one material and read material color, lighting, roughness and metallic
 * from per-face atlases.
 */
export function exportGlb(
  project: ProjectData,
  name = project.name,
  options: GlbExportOptions = {},
): ArrayBuffer {
  assertMarkerExportIsland(project);
  const sceneName = name || 'PIXEL3D';
  const origin = getExportOrigin(project.markers, project.settings.originMode);
  const markerNodes = (project.markers?.empties ?? []).map((marker) => {
    const [x, y, z] = getEmptyMarkerPosition(marker);
    return {
      name: marker.name,
      translation: [x - origin[0], y - origin[1], z - origin[2]],
      rotation: resolveMarkerQuaternion(marker.forward, marker.rotation),
    };
  });
  const root = {
    name: sceneName,
    ...(markerNodes.length > 0 && { children: markerNodes.map((_, i) => i + 1) }),
  };
  const scene = {
    asset: { version: '2.0', generator: 'PIXEL3D v0.1' },
    scene: 0,
    scenes: [{ name: sceneName, nodes: [0] }],
  };
  const needsSurfaceAtlas = project.materials.some(
    (material) => project.world.materialCounts.has(material.id) && materialHasRandomization(material),
  );
  const baked = options.baked ?? (needsSurfaceAtlas
    ? bakeRaytracedSurface(project, {
      texelsPerFace: options.surfaceResolution ?? 8,
      sampleGrid: 1,
      samplesPerPoint: 1,
      bounces: 1,
      surfaceOnly: true,
    })
    : undefined);
  if (baked && !baked.report.converged) throw new Error('烘焙未收敛，不能导出正式 GLB');
  const assetName = (name || 'PIXEL3D').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim() || 'PIXEL3D';
  const mesh = baked?.mesh ?? meshWorld(project.world, {
    local: false,
    uvScale: 1,
    ao: true,
    materials: project.materials,
    mergeCoplanar: true,
  });
  if (mesh.groups.length === 0) {
    throw new Error('场景里还没有体素，无法导出 GLB');
  }
  const chunks: Uint8Array[] = [];
  const views: GltfBufferView[] = [];
  const accessors: GltfAccessor[] = [];
  let byteOffset = 0;

  const pushView = (data: Uint8Array, target?: number): number => {
    const padding = (4 - (byteOffset % 4)) % 4;
    if (padding > 0) {
      chunks.push(new Uint8Array(padding));
      byteOffset += padding;
    }
    chunks.push(data);
    views.push({ buffer: 0, byteOffset, byteLength: data.byteLength, target });
    byteOffset += data.byteLength;
    return views.length - 1;
  };

  const positions = project.markers?.origin ? mesh.positions.map((value, index) => value - origin[index % 3]) : mesh.positions;
  const positionView = pushView(new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength), ARRAY_BUFFER);
  const normalView = pushView(new Uint8Array(mesh.normals.buffer, mesh.normals.byteOffset, mesh.normals.byteLength), ARRAY_BUFFER);
  const uvView = pushView(new Uint8Array(mesh.uvs.buffer, mesh.uvs.byteOffset, mesh.uvs.byteLength), ARRAY_BUFFER);
  const colorView = pushView(new Uint8Array(mesh.colors.buffer, mesh.colors.byteOffset, mesh.colors.byteLength), ARRAY_BUFFER);

  const vertexCount = mesh.positions.length / 3;
  const positionAccessor = accessors.push({
    bufferView: positionView,
    componentType: FLOAT,
    count: vertexCount,
    type: 'VEC3',
    min: boundsOf(positions, 3),
    max: maxBoundsOf(positions, 3),
  }) - 1;
  const normalAccessor = accessors.push({
    bufferView: normalView,
    componentType: FLOAT,
    count: vertexCount,
    type: 'VEC3',
  }) - 1;
  const uvAccessor = accessors.push({
    bufferView: uvView,
    componentType: FLOAT,
    count: vertexCount,
    type: 'VEC2',
  }) - 1;
  const colorAccessor = accessors.push({
    bufferView: colorView,
    componentType: FLOAT,
    count: vertexCount,
    type: 'VEC3',
  }) - 1;
  let tangentAccessor = -1;
  if (baked?.tangents) {
    const tangentView = pushView(
      new Uint8Array(
        baked.tangents.buffer,
        baked.tangents.byteOffset,
        baked.tangents.byteLength,
      ),
      ARRAY_BUFFER,
    );
    tangentAccessor = accessors.push({
      bufferView: tangentView,
      componentType: FLOAT,
      count: vertexCount,
      type: 'VEC4',
    }) - 1;
  }

  const materialById = new Map(project.materials.map((material) => [material.id, material]));
  const usedMaterials: number[] = [];
  const primitives: Array<Record<string, unknown>> = [];

  for (const group of mesh.groups) {
    if (group.count === 0) continue;
    const indices = mesh.indices.subarray(group.start, group.start + group.count);
    const indexView = pushView(
      new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength),
      ELEMENT_ARRAY_BUFFER,
    );
    const indexAccessor = accessors.push({
      bufferView: indexView,
      componentType: UNSIGNED_INT,
      count: indices.length,
      type: 'SCALAR',
    }) - 1;
    let materialIndex = 0;
    if (!baked) {
      materialIndex = usedMaterials.indexOf(group.material);
      if (materialIndex === -1) {
        usedMaterials.push(group.material);
        materialIndex = usedMaterials.length - 1;
      }
    }
    const attributes: Record<string, number> = {
      POSITION: positionAccessor,
      NORMAL: normalAccessor,
      TEXCOORD_0: uvAccessor,
      COLOR_0: colorAccessor,
    };
    if (tangentAccessor >= 0) attributes.TANGENT = tangentAccessor;
    primitives.push({
      attributes,
      indices: indexAccessor,
      material: materialIndex,
      mode: 4,
    });
  }

  let bakedMaterial: GltfMaterial | null = null;
  if (baked) {
    bakedMaterial = {
      name: `${assetName}_Baked`,
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: 0 },
        metallicFactor: 1, roughnessFactor: 1, metallicRoughnessTexture: { index: 2 },
      },
      emissiveFactor: [1, 1, 1], emissiveTexture: { index: 1 },
      normalTexture: { index: 3 }, doubleSided: false,
    };
    if (baked.hasSubsurface) bakedMaterial.extensions = {
      KHR_materials_diffuse_transmission: {
        diffuseTransmissionFactor: 1, diffuseTransmissionTexture: { index: 2 },
      },
    };
  }

  const materials: GltfMaterial[] = bakedMaterial
    ? [bakedMaterial]
    : usedMaterials.map((id) => {
      const source = materialById.get(id);
      if (!source) throw new Error(`体素引用了不存在的材质 #${id}`);
      const [r, g, b] = hexToLinear(source.baseColor);
      const [er, eg, eb] = hexToLinear(source.emissive);
      const material: GltfMaterial = {
        name: source.name,
        pbrMetallicRoughness: {
          baseColorFactor: [r, g, b, 1],
          metallicFactor: source.metallic,
          roughnessFactor: source.roughness,
        },
        emissiveFactor: [er, eg, eb].map(c => c * Math.min(1, Math.max(0, source.emissiveIntensity))),
        doubleSided: false,
      };
      if (source.emissiveIntensity > 1) {
        material.extensions = {
          KHR_materials_emissive_strength: { emissiveStrength: source.emissiveIntensity },
        };
      }
      if (source.subsurface > 0) {
        // An untextured export has no atlas, so the amount becomes constants:
        // light passes through diffusely and is tinted over one voxel of depth.
        const tint = 1 - source.subsurface * 0.3;
        material.extensions = {
          ...material.extensions,
          KHR_materials_diffuse_transmission: {
            diffuseTransmissionFactor: source.subsurface,
            diffuseTransmissionColorFactor: [r * 0.5 + 0.5, g * 0.5 + 0.5, b * 0.5 + 0.5],
          },
          KHR_materials_volume: {
            thicknessFactor: 1,
            attenuationDistance: tint > 0 ? 1 / Math.max(0.001, 1 - tint) : 1,
            attenuationColor: [tint, tint, tint],
          },
        };
      }
      return material;
    });

  const textureNames = ['BaseColor', 'Emissive', 'MetallicRoughnessSSS', 'Normal'];
  const encoded: EncodedTextureImage[] = baked ? [
    options.encodedImages?.albedo ?? pngImage(baked.albedo),
    options.encodedImages?.emissive ?? pngImage(baked.emissive),
    options.encodedImages?.metallicRoughness ?? pngImage(baked.metallicRoughness),
    options.encodedImages?.normal ?? pngImage(baked.normal),
  ] : [];
  if (encoded.slice(2).some(image => image.mimeType !== 'image/png')) throw new Error('PBR（含 SSS）和法线贴图必须保留无损 PNG');
  const imageViews = encoded.map(image => pushView(image.bytes));

  const binLength = byteOffset;
  const binPadding = (4 - (binLength % 4)) % 4;
  if (binPadding > 0) chunks.push(new Uint8Array(binPadding));
  const bin = concat(chunks);

  const gltf: Record<string, unknown> = {
    ...scene,
    nodes: [{ ...root, mesh: 0 }, ...markerNodes],
    meshes: [{ name: sceneName, primitives }],
    materials,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: bin.byteLength }],
  };
  if (baked) {
    gltf.images = encoded.map((image, i) => ({
      name: `${assetName}_${textureNames[i]}.${image.mimeType === 'image/jpeg' ? 'jpg' : 'png'}`, bufferView: imageViews[i], mimeType: image.mimeType,
    }));
    gltf.textures = encoded.map((_, i) => ({ name: `${assetName}_${textureNames[i]}`, sampler: 0, source: i }));
    // NEAREST filtering keeps hard pixel edges when the GLB textures are embedded; no generated mipmaps.
    gltf.samplers = [{ magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 }];
    gltf.extras = { pixel3dBake: {
      ...baked.report, textureSize: [baked.albedo.width, baked.albedo.height], texelsPerVoxel: baked.texelsPerFace,
      textureEncoding: Object.fromEntries(encoded.map((image, i) => [textureNames[i], { mimeType: image.mimeType, quality: image.quality }])),
      channels: { BaseColor: 'sRGB(baseColor*AO)', Emissive: 'sRGB(clamp(Le+direct+indirect,0,1))',
        MetallicRoughnessSSS: 'linear R=0,G=roughness,B=metallic,A=diffuseTransmission', Normal: 'linear tangent +Y' },
    } };
    if (baked.hasSubsurface) gltf.extensionsUsed = ['KHR_materials_diffuse_transmission'];

  } else {
    const extensionSet = new Set<string>();
    for (const group of mesh.groups) {
      const source = materialById.get(group.material);
      if (!source) continue;
      if (source.emissiveIntensity > 1) extensionSet.add('KHR_materials_emissive_strength');
      if (source.subsurface > 0) {
        extensionSet.add('KHR_materials_volume');
        extensionSet.add('KHR_materials_diffuse_transmission');
      }
    }
    if (extensionSet.size > 0) gltf.extensionsUsed = Array.from(extensionSet);
  }

  return packGlb(gltf, bin);
}

function packGlb(gltf: Record<string, unknown>, bin?: Uint8Array): ArrayBuffer {
  const jsonText = JSON.stringify(gltf);
  const jsonBytes = new TextEncoder().encode(jsonText);
  const jsonPadding = (4 - (jsonBytes.byteLength % 4)) % 4;
  const jsonLength = jsonBytes.byteLength + jsonPadding;

  const totalLength = 12 + 8 + jsonLength + (bin ? 8 + bin.byteLength : 0);
  const out = new ArrayBuffer(totalLength);
  const view = new DataView(out);
  let offset = 0;
  view.setUint32(offset, GLB_MAGIC, true); offset += 4;
  view.setUint32(offset, 2, true); offset += 4;
  view.setUint32(offset, totalLength, true); offset += 4;

  view.setUint32(offset, jsonLength, true); offset += 4;
  view.setUint32(offset, JSON_CHUNK, true); offset += 4;
  new Uint8Array(out, offset, jsonBytes.byteLength).set(jsonBytes);
  offset += jsonBytes.byteLength;
  for (let i = 0; i < jsonPadding; i++) new Uint8Array(out)[offset + i] = 0x20;
  offset += jsonPadding;

  if (bin) {
    view.setUint32(offset, bin.byteLength, true); offset += 4;
    view.setUint32(offset, BIN_CHUNK, true); offset += 4;
    new Uint8Array(out, offset, bin.byteLength).set(bin);
  }

  return out;
}

function boundsOf(array: Float32Array, components: number): number[] {
  const result = new Array(components).fill(Infinity);
  for (let i = 0; i < array.length; i++) {
    const slot = i % components;
    if (array[i] < result[slot]) result[slot] = array[i];
  }
  return result.map((value) => (Number.isFinite(value) ? value : 0));
}

function maxBoundsOf(array: Float32Array, components: number): number[] {
  const result = new Array(components).fill(-Infinity);
  for (let i = 0; i < array.length; i++) {
    const slot = i % components;
    if (array[i] > result[slot]) result[slot] = array[i];
  }
  return result.map((value) => (Number.isFinite(value) ? value : 0));
}

function pngImage(texture: BakedTexture): EncodedTextureImage {
  return {
    bytes: encodePng(texture.width, texture.height, texture.rgba),
    mimeType: 'image/png',
  };
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}


