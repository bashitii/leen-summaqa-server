// IMAGE PROCESSING. Runs on the server, so it works the same in every browser (Safari cannot make WebP files itself).
// One uploaded picture becomes three WebP files, 480 / 960 / 1600 px wide. The pages pick the smallest one that fits the screen
// (see client lib/img.ts), so a phone downloads ~60 KB instead of a multi-megabyte original. That keeps the storage bandwidth low.
import sharp from 'sharp';

export const WIDTHS = [480, 960, 1600] as const;

export async function toWebpSizes(input: Buffer): Promise<{ w: number; data: Buffer }[]> {
  // .rotate() with no argument applies the photo's own orientation tag, so phone photos are not saved sideways.
  const img = sharp(input, { failOn: 'none' }).rotate();
  const out: { w: number; data: Buffer }[] = [];
  // One width at a time (not in parallel) to keep memory low on a small server.
  for (const w of WIDTHS) out.push({ w, data: await img.clone().resize({ width: w, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer() });
  return out;
}
