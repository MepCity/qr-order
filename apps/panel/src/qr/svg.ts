import type { QrMatrix } from './encode';

export interface QrSvg {
  readonly size: number;
  readonly path: string;
}

/**
 * Renders a QR matrix with a standard 4-module quiet zone into a single compact SVG path string.
 * Adjacent dark modules on each row are merged into one horizontal rectangle to avoid subpixel seams.
 */
export function qrToSvgPath(matrix: QrMatrix, quietZone = 4): QrSvg {
  const total = matrix.size + quietZone * 2;
  const commands: string[] = [];
  for (let r = 0; r < matrix.size; r++) {
    const row = matrix.modules[r];
    if (!row) continue;
    let c = 0;
    while (c < matrix.size) {
      if (!row[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < matrix.size && row[c]) c++;
      const run = c - start;
      commands.push(`M${start + quietZone} ${r + quietZone}h${run}v1h-${run}z`);
    }
  }
  return { size: total, path: commands.join('') };
}
