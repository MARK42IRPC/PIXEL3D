import { afterEach, describe, expect, it, vi } from 'vitest';
import { bakeRaytracedSurface } from '../src/render/raytrace/bake';
import { emptyProject } from '../src/core/serialize';
import { exportGlb } from '../src/core/export/glb';
import { encodeBakedImages, TEXTURE_COMPRESSION_OPTIONS, textureCompressionQuality, type TextureCompression } from '../src/core/export/textureEncoding';

afterEach(() => vi.unstubAllGlobals());
function surface() {
  const p = emptyProject('Compression'); p.world.set(0, 0, 0, 1); p.world.set(1, 0, 0, 2);
  p.materials[0].subsurface = 0; p.materials[1].subsurface = 0.73;
  return { p, b: bakeRaytracedSurface(p, { texelsPerFace: 4, surfaceOnly: true, edgeBevel: 0.25 }) };
}
function canvasEncoder(mimeType = 'image/jpeg') {
  const qualities: number[] = [], pixels: Uint8ClampedArray[] = [];
  vi.stubGlobal('document', undefined);
  vi.stubGlobal('ImageData', class { constructor(public data: Uint8ClampedArray) {} });
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return { putImageData: (image: ImageData) => pixels.push(image.data) }; }
    async convertToBlob(options: { type: string; quality: number }) {
      expect(options.type).toBe('image/jpeg'); qualities.push(options.quality);
      return new Blob([new Uint8Array([255, 216, 255, 217])], { type: mimeType });
    }
  });
  return { qualities, pixels };
}
describe('selectable texture compression', () => {
  it('restores PNG and the three original JPEG quality choices', () => {
    expect(TEXTURE_COMPRESSION_OPTIONS.map(o => o.value)).toEqual(['lossless', 'jpeg-95', 'jpeg-85', 'jpeg-70']);
    expect(TEXTURE_COMPRESSION_OPTIONS.map(o => textureCompressionQuality(o.value))).toEqual([null, 95, 85, 70]);
    expect(() => textureCompressionQuality('jpeg-1' as TextureCompression)).toThrow('不支持');
  });
  it.each(['jpeg-95', 'jpeg-85', 'jpeg-70'] as const)('encodes only color maps as %s in a Worker environment', async compression => {
    const { p, b } = surface(), calls = canvasEncoder();
    const original = await encodeBakedImages(b);
    const images = await encodeBakedImages(b, compression);
    expect(calls.qualities).toEqual([textureCompressionQuality(compression)! / 100, textureCompressionQuality(compression)! / 100]);
    expect(calls.pixels).toEqual([new Uint8ClampedArray(b.albedo.rgba), new Uint8ClampedArray(b.emissive.rgba)]);
    expect(images.albedo.mimeType).toBe('image/jpeg'); expect(images.emissive.mimeType).toBe('image/jpeg');
    // Includes RGB data underneath zero SSS alpha and all tangent-space normals.
    expect(images.metallicRoughness).toEqual(original.metallicRoughness); expect(images.normal).toEqual(original.normal);
    const glb = exportGlb(p, p.name, { baked: b, encodedImages: images });
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, new DataView(glb).getUint32(12, true))));
    expect(json.images.map((i: any) => i.name)).toEqual(['Compression_BaseColor.jpg', 'Compression_Emissive.jpg', 'Compression_MetallicRoughnessSSS.png', 'Compression_Normal.png']);
    expect(json.extras.pixel3dBake.textureEncoding.BaseColor.quality).toBe(textureCompressionQuality(compression)! / 100);
    expect(json.materials[0].extensions.KHR_materials_diffuse_transmission.diffuseTransmissionTexture.index).toBe(2);
    expect(() => exportGlb(p, p.name, { baked: b, encodedImages: { ...images, metallicRoughness: images.albedo } })).toThrow('无损 PNG');
    expect(() => exportGlb(p, p.name, { baked: b, encodedImages: { ...images, normal: images.albedo } })).toThrow('无损 PNG');
  });
  it('does not silently substitute PNG when JPEG encoding is unavailable', async () => {
    const { b } = surface(); vi.stubGlobal('OffscreenCanvas', undefined); vi.stubGlobal('document', undefined);
    await expect(encodeBakedImages(b, 'jpeg-85')).rejects.toThrow('不支持 JPEG');
    canvasEncoder('image/png');
    await expect(encodeBakedImages(b, 'jpeg-85')).rejects.toThrow('未能生成 JPEG');
  });
});
