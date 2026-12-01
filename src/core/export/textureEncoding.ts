import type { BakedSurface, BakedTexture } from '../../render/raytrace/bake';
import { encodePngCompressed } from './png';

export type TextureCompression = 'lossless' | 'jpeg-95' | 'jpeg-85' | 'jpeg-70';
export const TEXTURE_COMPRESSION_OPTIONS: ReadonlyArray<{ value: TextureCompression; label: string }> = [
  { value: 'lossless', label: '无损 · PNG（全部四张）' },
  { value: 'jpeg-95', label: '低压缩 · JPEG 95%' },
  { value: 'jpeg-85', label: '标准 · JPEG 85%' },
  { value: 'jpeg-70', label: '高压缩 · JPEG 70%' },
];
export interface EncodedTextureImage { bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg'; quality?: number }
export interface EncodedBakedImages {
  albedo: EncodedTextureImage; emissive: EncodedTextureImage;
  metallicRoughness: EncodedTextureImage; normal: EncodedTextureImage;
}
export function textureCompressionQuality(compression: TextureCompression): number | null {
  switch (compression) {
    case 'lossless': return null;
    case 'jpeg-95': return 95;
    case 'jpeg-85': return 85;
    case 'jpeg-70': return 70;
    default: throw new Error(`不支持的贴图压缩选项：${compression}`);
  }
}
/** Compression changes only final color encoding, never transport or sampling.
 * Packed PBR (including SSS alpha) and tangent normals always stay lossless. */
export async function encodeBakedImages(baked: BakedSurface, compression: TextureCompression = 'lossless'): Promise<EncodedBakedImages> {
  const quality = textureCompressionQuality(compression);
  const png = async (texture: BakedTexture): Promise<EncodedTextureImage> => ({
    bytes: await encodePngCompressed(texture.width, texture.height, texture.rgba), mimeType: 'image/png',
  });
  const color = (texture: BakedTexture) => quality === null ? png(texture) : jpegImage(texture, quality / 100);
  const [albedo, emissive, metallicRoughness, normal] = await Promise.all([
    color(baked.albedo), color(baked.emissive), png(baked.metallicRoughness), png(baked.normal),
  ]);
  return { albedo, emissive, metallicRoughness, normal };
}

async function jpegImage(texture: BakedTexture, quality: number): Promise<EncodedTextureImage> {
  const pixels = new Uint8ClampedArray(texture.rgba);
  let blob: Blob | null;
  if (typeof OffscreenCanvas !== 'undefined') {
    // Works inside the actual baking Worker, where document is unavailable.
    const canvas = new OffscreenCanvas(texture.width, texture.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法创建 JPEG 编码画布，请选择无损 PNG');
    context.putImageData(new ImageData(pixels, texture.width, texture.height), 0, 0);
    blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  } else if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = texture.width; canvas.height = texture.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法创建 JPEG 编码画布，请选择无损 PNG');
    context.putImageData(new ImageData(pixels, texture.width, texture.height), 0, 0);
    blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  } else throw new Error('当前环境不支持 JPEG 编码，请选择无损 PNG');
  // A browser may substitute PNG for unsupported formats; never report JPEG then.
  if (!blob || blob.type !== 'image/jpeg') throw new Error('浏览器未能生成 JPEG，请选择无损 PNG');
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: 'image/jpeg', quality };
}
