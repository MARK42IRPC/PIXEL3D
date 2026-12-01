const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

/**
 * Minimal RGBA PNG encoder. The payload is wrapped in stored (uncompressed)
 * deflate blocks so the exporter stays dependency-free in both the browser and
 * Vitest's Node environment.
 */
export function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  if (width <= 0 || height <= 0) throw new Error('PNG 尺寸无效');
  if (rgba.length !== width * height * 4) throw new Error('PNG 像素长度与尺寸不一致');

  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const destination = y * (stride + 1);
    raw[destination] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), destination + 1);
  }

  return concat([
    SIGNATURE,
    chunk('IHDR', ihdr(width, height)),
    chunk('IDAT', zlibStore(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

/** Browser/Worker native lossless compression. The synchronous encoder remains a portable fallback. */
export async function encodePngCompressed(width: number, height: number, rgba: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') return encodePng(width, height, rgba);
  if (width <= 0 || height <= 0 || rgba.length !== width * height * 4) throw new Error('PNG 像素尺寸无效');
  const stride = width * 4, raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  return concat([SIGNATURE, chunk('IHDR', ihdr(width, height)), chunk('IDAT', compressed), chunk('IEND', new Uint8Array(0))]);
}

function ihdr(width: number, height: number): Uint8Array {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  data[8] = 8;
  data[9] = 6;
  data[10] = 0;
  data[11] = 0;
  data[12] = 0;
  return data;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out.set(typeBytes, 4);
  out.set(data, 8);
  const crc = crc32(out, 4, 8 + data.length);
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function zlibStore(data: Uint8Array): Uint8Array {
  const blockSize = 65535;
  const blocks = Math.max(1, Math.ceil(data.length / blockSize));
  const out = new Uint8Array(2 + data.length + blocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let offset = 2;
  for (let block = 0; block < blocks; block++) {
    const start = block * blockSize;
    const end = Math.min(data.length, start + blockSize);
    const length = end - start;
    out[offset++] = block === blocks - 1 ? 1 : 0;
    out[offset++] = length & 0xff;
    out[offset++] = (length >>> 8) & 0xff;
    const inverse = ~length & 0xffff;
    out[offset++] = inverse & 0xff;
    out[offset++] = (inverse >>> 8) & 0xff;
    out.set(data.subarray(start, end), offset);
    offset += length;
  }
  const adler = adler32(data);
  out[offset++] = (adler >>> 24) & 0xff;
  out[offset++] = (adler >>> 16) & 0xff;
  out[offset++] = (adler >>> 8) & 0xff;
  out[offset++] = adler & 0xff;
  return out.subarray(0, offset);
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; i++) {
    a = (a + data[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function crc32(data: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
