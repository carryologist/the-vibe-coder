import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { getAllPosts } from "../src/lib/posts";

async function files(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const results: string[] = [];
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...await files(file));
    else if (entry.isFile()) results.push(file);
  }
  return results;
}

/** Preserve original URLs, dimensions, and pixels; only replace smaller lossless PNG encodings. */
export async function optimizePng(file: string): Promise<number> {
  const input = await fs.readFile(file);
  const meta = await sharp(input).metadata();
  if ((meta.pages ?? 1) > 1 || meta.depth !== "uchar") return 0;
  const output = await sharp(input).keepMetadata().png({ compressionLevel: 9, adaptiveFiltering: true, palette: false }).toBuffer();
  if (output.length >= input.length) return 0;
  await fs.writeFile(file, output);
  return input.length - output.length;
}

export async function prepareImages() {
  let saved = 0;
  const images = await files(path.join(process.cwd(), "public/images"));
  for (const file of images) {
    if (/\.png$/i.test(file)) saved += await optimizePng(file);
  }
  const target = path.join(process.cwd(), "content/og-backgrounds");
  await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(target, { recursive: true });
  let generated = 0;
  for (const post of getAllPosts()) {
    const match = post.content.match(/!\[[^\]]*\]\(([^)]+)\)/);
    const src = match?.[1].trim().split(/\s+/)[0];
    if (!src || !/^\/images\/[A-Za-z0-9._/-]+$/.test(src) || src.split("/").includes("..")) continue;
    const file = path.join(process.cwd(), "public", src);
    try { await fs.access(file); } catch { continue; }
    // Social-card backgrounds are displayed under a dark overlay, not as full-resolution screenshots.
    await sharp(file).rotate().resize(1200, 630, { fit: "cover", withoutEnlargement: true })
      .jpeg({ quality: 75, mozjpeg: true }).toFile(path.join(target, `${post.slug}.jpg`));
    generated++;
  }
  console.log(`[prepare-images] Saved ${saved} bytes losslessly; prepared ${generated} small OG backgrounds`);
}

if (process.argv[1]?.endsWith("prepare-images.ts")) {
  prepareImages().catch((error) => { console.error(error); process.exitCode = 1; });
}
