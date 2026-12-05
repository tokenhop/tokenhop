// Regenerate the public WebP logos with `node scripts/logos-webp.mjs`.
import { readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const sourceDir = fileURLToPath(new URL("../assets/providers/", import.meta.url));
const publicDir = fileURLToPath(new URL("../public/providers/", import.meta.url));
const pngs = (await readdir(sourceDir)).filter((name) => name.endsWith(".png"));
let before = 0;
let after = 0;

for (const name of pngs) {
  const source = join(sourceDir, name);
  before += (await stat(source)).size;
  const webp = await sharp(source)
    .resize(112, 112, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 80, alphaQuality: 80, effort: 6, smartSubsample: true })
    .toBuffer();
  await writeFile(join(publicDir, name.replace(/\.png$/, ".webp")), webp);
  after += webp.length;
}

console.log(`${pngs.length} logos: PNG ${before} bytes; WebP ${after} bytes`);
