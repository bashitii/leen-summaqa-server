// ONE-TIME IMAGE FIX. Old uploads were saved as big PNG files (2 to 7 MB each) and every visitor downloaded them in full,
// which used up Supabase's free bandwidth. This script turns each of those PNGs into three small WebP files
// (480 / 960 / 1600 px wide) and points the website at the 1600 px one. New uploads are already converted by the server.
//
// Run from the server folder (it reads .env, nothing is printed or sent anywhere else):
//   npm install                              (installs "sharp", the image tool)
//   node scripts/convert-images.mjs          DRY RUN: only lists what it would do, changes nothing
//   node scripts/convert-images.mjs --apply  converts, uploads the WebP files and updates the database
//   add --delete-old                         (together with --apply) also deletes the old PNG files in the same run
import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';

const APPLY = process.argv.includes('--apply'), DELETE_OLD = process.argv.includes('--delete-old');
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) { console.error('Run this inside the server folder, where .env is.'); process.exit(1); }
const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const WIDTHS = [480, 960, 1600];

// Every place a picture address is stored: [table, column, is it JSON?]. Each table's primary key is "id".
const PLACES = [['product_images', 'url', false], ['collections', 'hero_image_url', false], ['journal_posts', 'image_url', false], ['homepage_content', 'data', true]];
// Matches  https://<project>.supabase.co/storage/v1/object/public/<bucket>/<file>.png
const PNG_URL = /https?:\/\/[^"'\s\\)]+\/storage\/v1\/object\/public\/([a-z0-9_-]+)\/([^"'\s\\)?]+?\.png)/gi;
const asText = (v, isJson) => (isJson ? JSON.stringify(v) : String(v ?? ''));
const mb = (n) => (n / 1048576).toFixed(2);

// 1. Find every PNG address in use.
const rows = [];                                   // { table, column, isJson, id, value }
const found = new Map();                           // old url -> { bucket, path }
for (const [table, column, isJson] of PLACES) {
  const { data, error } = await db.from(table).select(`id, ${column}`);
  if (error) { console.error(`Could not read ${table}: ${error.message}`); process.exit(1); }
  for (const r of data ?? []) {
    const text = asText(r[column], isJson); let hit = false;
    for (const m of text.matchAll(PNG_URL)) { found.set(m[0], { bucket: m[1], path: m[2] }); hit = true; }
    if (hit) rows.push({ table, column, isJson, id: r.id, value: r[column] });
  }
}
console.log(`${found.size} PNG picture(s) in use, in ${rows.length} database row(s).${APPLY ? '' : '  (DRY RUN, nothing is changed)'}\n`);

// 2. Convert each one.
const map = new Map();                             // old url -> new 1600 px url
let before = 0, after = 0;
for (const [oldUrl, { bucket, path }] of found) {
  const { data: blob, error } = await db.storage.from(bucket).download(path);
  if (error || !blob) { console.log(`SKIP  ${bucket}/${path}  (could not download: ${error?.message ?? 'empty'})`); continue; }
  const input = Buffer.from(await blob.arrayBuffer()); before += input.length;
  const base = path.replace(/\.png$/i, '');
  const img = sharp(input, { failOn: 'none' }).rotate();
  let sizes = '', newUrl = '';
  for (const w of WIDTHS) {
    const data = await img.clone().resize({ width: w, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    if (w === 1600) after += data.length;
    sizes += ` ${w}px=${(data.length / 1024).toFixed(0)}KB`;
    const name = `${base}-${w}.webp`;
    if (APPLY) { const up = await db.storage.from(bucket).upload(name, data, { contentType: 'image/webp', cacheControl: '31536000', upsert: true }); if (up.error) throw up.error; }
    if (w === 1600) newUrl = db.storage.from(bucket).getPublicUrl(name).data.publicUrl;
  }
  map.set(oldUrl, newUrl);
  console.log(`${APPLY ? 'DONE' : 'WOULD'}  ${bucket}/${path}  ${mb(input.length)} MB ->${sizes}`);
}
console.log(`\nSize of one view of every picture: ${mb(before)} MB before, ${mb(after)} MB after.`);

// 3. Point the database at the new files.
if (APPLY) {
  for (const r of rows) {
    let text = asText(r.value, r.isJson);
    for (const [oldUrl, newUrl] of map) text = text.split(oldUrl).join(newUrl);
    const next = r.isJson ? JSON.parse(text) : text;
    const { error } = await db.from(r.table).update({ [r.column]: next }).eq('id', r.id);
    if (error) console.log(`FAILED to update ${r.table} ${r.id}: ${error.message}`);
  }
  console.log(`Updated ${rows.length} database row(s).`);
  if (DELETE_OLD) {
    for (const [oldUrl, { bucket, path }] of found) if (map.has(oldUrl)) await db.storage.from(bucket).remove([path]);
    console.log('Old PNG files deleted.');
  } else console.log('Old PNG files were kept. Nothing on the site uses them any more, so they cost no bandwidth; they only take storage space.');
} else console.log('\nLooks fine? Run again with --apply.');
