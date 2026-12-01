export type Rgb = [number, number, number];

/** Parses #rrggbb (or #rgb) into linear-light RGB. */
export function hexToLinear(value: string): Rgb {
  const hex = normalizeHex(value);
  return [
    srgbToLinear(parseInt(hex.slice(1, 3), 16) / 255),
    srgbToLinear(parseInt(hex.slice(3, 5), 16) / 255),
    srgbToLinear(parseInt(hex.slice(5, 7), 16) / 255),
  ];
}

export function hexToSrgb255(value: string): Rgb {
  const hex = normalizeHex(value);
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

export function srgbToLinear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(value: number): number {
  return value <= 0.0031308 ? value * 12.92 : 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
}

function normalizeHex(value: string): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  if (match) return `#${match[1]}`;
  const short = /^#?([0-9a-f]{3})$/i.exec(value.trim());
  if (short) {
    const [r, g, b] = short[1];
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return '#000000';
}
