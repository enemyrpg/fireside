import { PNG } from 'pngjs';

// Discord makes an embed only as wide as its content, so a grid of short
// numbers ends up narrow. A wide image under the fields stretches the embed to
// its full width. The strip is drawn here, in the post colour: no game art.

/** Wider than Discord ever shows an embed image, so it always fills the width. */
export const BANNER_WIDTH = 1200;
export const BANNER_HEIGHT = 8;

/** A thin strip in `color` (0xRRGGBB) that fades out towards the right. */
export function banner(color: number): Buffer {
  const png = new PNG({ width: BANNER_WIDTH, height: BANNER_HEIGHT });
  const r = (color >> 16) & 0xff;
  const g = (color >> 8) & 0xff;
  const b = color & 0xff;
  for (let x = 0; x < BANNER_WIDTH; x++) {
    const alpha = Math.round(255 * (1 - (0.85 * x) / (BANNER_WIDTH - 1)));
    for (let y = 0; y < BANNER_HEIGHT; y++) {
      const i = (y * BANNER_WIDTH + x) * 4;
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = alpha;
    }
  }
  return PNG.sync.write(png);
}
