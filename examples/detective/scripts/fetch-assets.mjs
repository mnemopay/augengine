// Fetch the CC0 set-dressing assets for the detective game from Poly Haven and
// pack them for the web:
//   public/materials/<id>/{diff,nor,arm}.webp   1k PBR surface sets (ffmpeg libwebp)
//   public/props/<id>.glb                       furniture + props packed to GLB, textures resized + webp (ffmpeg)
//   public/env/<id>.hdr                         equirect HDR for image-based lighting
//   public/materials/SOURCES.md                 what came from where (all CC0)
//
//   node scripts/fetch-assets.mjs            # everything missing
//   node scripts/fetch-assets.mjs --force    # re-download + re-pack
//   RAW_DIR=… overrides where the raw downloads are kept (default .assets-raw/, gitignored).
//   Needs `ffmpeg` on PATH (WebP + resizing) and curl; no native Node modules.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function toWebp(src, dest, quality) {
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", src, "-c:v", "libwebp", "-quality", String(quality), "-compression_level", "6", dest], { stdio: "pipe" });
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pub = join(root, "public");
const raw = process.env.RAW_DIR || join(root, ".assets-raw");
const force = process.argv.includes("--force");
const API = "https://api.polyhaven.com/files/";

/** Surface sets: Poly Haven texture id -> output folder name. */
const MATERIALS = {
  herringbone_parquet: "parquet",
  wood_floor_worn: "wood_floor",
  painted_plaster_wall: "plaster",
  ceiling_interior: "ceiling",
  quatrefoil_jacquard_fabric: "rug",
  wood_plank_wall: "panelling",
  wood_table_worn: "wood_table",
  red_brick: "brick",
  stone_tiles: "stone",
  floor_tiles_06: "kitchen_tiles",
  terracotta_floor_tiles: "terracotta",
  terrazzo_tiles: "terrazzo",
  dirty_carpet: "carpet",
  dark_wooden_planks: "dark_planks",
};

/** Props: Poly Haven model id -> texture size to pack. Large pieces keep 1k, small ones 512. */
const PROPS = {
  sofa_03: 1024,
  Rockingchair_01: 1024,
  gothic_coffee_table: 1024,
  side_table_tall_01: 512,
  mantel_clock_01: 512,
  brass_candleholders: 512,
  vintage_oil_lamp: 512,
  Chandelier_01: 512,
  potted_plant_04: 512,
  wooden_bookshelf_worn: 1024,
  painted_wooden_table: 1024,
  painted_wooden_chair_01: 512,
  painted_wooden_cabinet: 1024,
  desk_lamp_arm_01: 512,
  round_wooden_table_02: 1024,
  wooden_stool_02: 512,
  vintage_electric_kettle: 512,
  wall_clock: 512,
  painted_wooden_bench: 1024,
  fern_02: 512,
  // Dead Air (Lagos, 1957)
  ceiling_fan: 512,
  metal_office_desk: 1024,
  metal_stool_01: 512,
  dining_chair_02: 512,
  steel_frame_shelves_01: 1024,
  drawer_cabinet: 1024,
  vintage_radio_transceiver: 512,
  hanging_industrial_lamp: 512,
  industrial_wall_sconce: 512,
};

const HDRIS = ["old_room"];

mkdirSync(raw, { recursive: true });
const sources = [];

async function fetchJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

/** curl rather than fetch: Node's fetch stalled on the Poly Haven CDN on Windows; curl is everywhere the script runs. */
async function download(url, dest) {
  if (!force && existsSync(dest) && statSync(dest).size > 0) return dest;
  mkdirSync(dirname(dest), { recursive: true });
  process.stdout.write(`  get ${url.split("/").pop()}
`);
  execFileSync("curl", ["-sSL", "--fail", "--max-time", "180", "-o", dest, url], { stdio: "pipe" });
  if (!existsSync(dest) || statSync(dest).size === 0) throw new Error(`${url}: empty download`);
  return dest;
}

/**
 * Pack a .gltf + .bin + image files into one .glb, converting every image to
 * WebP at most `texSize` px on its long side (ffmpeg). Pure JSON surgery: the
 * geometry buffer is kept byte for byte and the images are appended to it as
 * new bufferViews, so no glTF library (and no native image module) is needed.
 */
function packGlb(gltfPath, out, texSize, remoteBase) {
  const dir = dirname(gltfPath);
  const g = JSON.parse(readFileSync(gltfPath, "utf8"));
  if ((g.buffers ?? []).length !== 1) throw new Error(`${gltfPath}: expected one buffer, got ${(g.buffers ?? []).length}`);
  const parts = [readFileSync(join(dir, decodeURIComponent(g.buffers[0].uri)))];
  let offset = parts[0].length;
  const pad = (n) => (4 - (n % 4)) % 4;
  g.bufferViews ??= [];
  for (const img of g.images ?? []) {
    if (!img.uri) continue;
    const src = join(dir, decodeURIComponent(img.uri));
    // Poly Haven's include list occasionally omits a texture the glTF references; fetch it from beside the glTF.
    if (!existsSync(src) && remoteBase) execFileSync("curl", ["-sSL", "--fail", "--max-time", "180", "--create-dirs", "-o", src, `${remoteBase}/${img.uri}`], { stdio: "pipe" });
    const webp = src.replace(/\.[a-z]+$/i, `_${texSize}.webp`);
    if (!existsSync(webp)) {
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", src, "-vf", `scale='min(${texSize},iw)':-2`, "-c:v", "libwebp", "-quality", "82", "-compression_level", "6", webp], { stdio: "pipe" });
    }
    const bytes = readFileSync(webp);
    const p = pad(offset);
    if (p) { parts.push(Buffer.alloc(p)); offset += p; }
    g.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length });
    parts.push(bytes);
    offset += bytes.length;
    img.bufferView = g.bufferViews.length - 1;
    img.mimeType = "image/webp";
    delete img.uri;
  }
  const bin = Buffer.concat(parts);
  const binPadded = Buffer.concat([bin, Buffer.alloc(pad(bin.length))]);
  g.buffers[0] = { byteLength: bin.length };
  const json = Buffer.from(JSON.stringify(g), "utf8");
  const jsonPadded = Buffer.concat([json, Buffer.alloc(pad(json.length), 0x20)]);
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonPadded.length + 8 + binPadded.length, 8);
  const chunk = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
  writeFileSync(out, Buffer.concat([header, chunk(jsonPadded.length, 0x4e4f534a), jsonPadded, chunk(binPadded.length, 0x004e4942), binPadded]));
}

function md5(path) {
  return createHash("md5").update(readFileSync(path)).digest("hex");
}

async function material(id, name) {
  const outDir = join(pub, "materials", name);
  const want = { diff: ["Diffuse", 80], nor: ["nor_gl", 90], arm: ["arm", 80] };
  if (!force && Object.keys(want).every((k) => existsSync(join(outDir, `${k}.webp`)))) {
    sources.push(`- materials/${name}: https://polyhaven.com/a/${id} (CC0)`);
    return;
  }
  const files = await fetchJson(API + id);
  mkdirSync(outDir, { recursive: true });
  for (const [out, [key, quality]] of Object.entries(want)) {
    const entry = files[key]?.["1k"]?.jpg;
    if (!entry) throw new Error(`${id}: no 1k jpg for ${key}`);
    const src = await download(entry.url, join(raw, "textures", id, `${key}_1k.jpg`));
    if (entry.md5 && md5(src) !== entry.md5) throw new Error(`${id}/${key}: md5 mismatch`);
    toWebp(src, join(outDir, `${out}.webp`), quality);
  }
  sources.push(`- materials/${name}: https://polyhaven.com/a/${id} (CC0)`);
  console.log("material", name);
}

async function prop(id, texSize) {
  const out = join(pub, "props", `${id}.glb`);
  if (!force && existsSync(out)) {
    sources.push(`- props/${id}.glb: https://polyhaven.com/a/${id} (CC0)`);
    return;
  }
  const files = await fetchJson(API + id);
  const gltf = files.gltf?.["1k"]?.gltf;
  if (!gltf) throw new Error(`${id}: no 1k gltf`);
  const dir = join(raw, "models", id);
  const main = await download(gltf.url, join(dir, `${id}_1k.gltf`));
  for (const [rel, inc] of Object.entries(gltf.include ?? {})) {
    let dest = await download(inc.url, join(dir, rel));
    if (inc.md5 && md5(dest) !== inc.md5) {
      rmSync(dest, { force: true });
      dest = await download(inc.url, join(dir, rel));
      if (md5(dest) !== inc.md5) console.warn(`  warning: ${id}/${rel} md5 differs from the listing (kept the download)`);
    }
  }
  mkdirSync(dirname(out), { recursive: true });
  packGlb(main, out, texSize, gltf.url.replace(/\/[^/]+$/, ""));
  sources.push(`- props/${id}.glb: https://polyhaven.com/a/${id} (CC0)`);
  console.log("prop", id, Math.round(statSync(out).size / 1024), "KB");
}

async function hdri(id) {
  const out = join(pub, "env", `${id}.hdr`);
  if (!force && existsSync(out)) {
    sources.push(`- env/${id}.hdr: https://polyhaven.com/a/${id} (CC0)`);
    return;
  }
  const files = await fetchJson(API + id);
  const entry = files.hdri?.["1k"]?.hdr;
  if (!entry) throw new Error(`${id}: no 1k hdr`);
  await download(entry.url, out);
  sources.push(`- env/${id}.hdr: https://polyhaven.com/a/${id} (CC0)`);
  console.log("hdri", id, Math.round(statSync(out).size / 1024), "KB");
}

const failures = [];
for (const [id, name] of Object.entries(MATERIALS)) await material(id, name).catch((e) => failures.push(`${id}: ${e.message}`));
for (const [id, size] of Object.entries(PROPS)) await prop(id, size).catch((e) => failures.push(`${id}: ${e.message}`));
for (const id of HDRIS) await hdri(id).catch((e) => failures.push(`${id}: ${e.message}`));

writeFileSync(
  join(pub, "materials", "SOURCES.md"),
  ["# Set-dressing sources", "", "Everything below is CC0 from Poly Haven (https://polyhaven.com/license), fetched and packed by `scripts/fetch-assets.mjs`.", "", ...sources.sort(), ""].join("\n"),
);
if (failures.length) {
  console.error("FAILED:\n" + failures.join("\n"));
  process.exit(1);
}
console.log("done:", sources.length, "assets");
