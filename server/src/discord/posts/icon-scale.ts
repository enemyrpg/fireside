import { PNG } from 'pngjs';

// Discord shows a small thumbnail at its own size, so a 30 px item icon looks
// lost in the corner of a post. Scaling it up with nearest neighbour keeps the
// game's pixel art sharp.

/** Discord shows thumbnails up to this size; a scaled icon stays within it. */
export const THUMBNAIL_MAX = 80;
/** Never more than this, so icons look alike whatever their size. */
const MAX_FACTOR = 3;

/**
 * The icon scaled up 2× or 3× (nearest neighbour), as large as fits in
 * {@link THUMBNAIL_MAX}. Returns the icon unchanged when it is already large
 * or can't be read: a post never fails because of its icon.
 */
export function scaleIcon(png: Buffer): Buffer {
  let source: PNG;
  try {
    source = PNG.sync.read(png);
  } catch {
    return png;
  }
  const factor = Math.min(
    MAX_FACTOR,
    Math.floor(THUMBNAIL_MAX / Math.max(source.width, source.height, 1)),
  );
  if (factor < 2) return png;
  const width = source.width * factor;
  const height = source.height * factor;
  const scaled = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (Math.floor(y / factor) * source.width + Math.floor(x / factor)) * 4;
      source.data.copy(scaled.data, (y * width + x) * 4, from, from + 4);
    }
  }
  return PNG.sync.write(scaled);
}
