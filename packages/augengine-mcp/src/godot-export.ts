/**
 * SceneSpec -> Godot 4.4 project tree.
 *
 * `@blackpig/game-assets` also emits Godot projects, but it generates a whole
 * 2D game from a one-line goal — it never reads a SceneSpec. This exporter is
 * the thing `augengine.export_godot` actually promises: the *current* scene
 * graph, written out as a `.tscn` Godot can open, for native targets the
 * browser runtime does not reach.
 *
 * Mapping:
 *   Transform  -> Node3D transform
 *   Mesh       -> MeshInstance3D + Box/Sphere/Cylinder/PlaneMesh sub-resource
 *                 (sizes match the engine primitives, see GODOT_PRIMITIVE_SIZES)
 *   glTF mesh  -> the model's .glb written to models/ and instanced
 *                 (ext_resource PackedScene), one instance per model
 *   Light      -> DirectionalLight3D / OmniLight3D / SpotLight3D
 *   Camera     -> Camera3D (fov converted to degrees)
 *   Persona    -> metadata on the node, so narrative data survives the trip
 *
 * Transform3D is emitted in Godot's four-vector form: x-axis, y-axis, z-axis,
 * origin. Basis axes are the rotation columns scaled componentwise.
 *
 * Where files land: everything this exporter writes stays inside the export
 * directory, and the export directory stays inside the server's export root.
 * Output paths are requested by the calling agent and model file names come
 * from entity names in the scene, so both are untrusted: `..`, absolute paths,
 * drive letters and symlinks that point outside are all refused before a
 * single byte is written (see `resolveInside` / `assertWritableInside`).
 */

import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { SceneSpec } from "@mnemopay/augengine";
import { renderProjectGodot, renderTscn, type RenderTscnOptions } from "./godot-tscn.js";

export { renderTscn, renderProjectGodot };

export interface GodotExportResult {
  projectDir: string;
  sceneFile: string;
  nodeCount: number;
  files: string[];
  /** Model urls that could not be written (e.g. in-memory blob: urls), with why. */
  missingModels: { url: string; reason: string }[];
}

export interface GodotExportOptions extends RenderTscnOptions {
  /** Directory project-path model urls are read from. Reads outside it are refused. */
  assetRoot?: string;
  /**
   * Directory the export must stay inside. When set, `outputDir` is resolved
   * against it and refused if it escapes (lexically or through a symlink).
   */
  exportRoot?: string;
}

const DATA_GLB = /^data:model\/gltf-binary;base64,/;

// ---------------------------------------------------------------- path safety

/** `child` is `root` itself or somewhere below it (both already absolute + normalised). */
function isInside(root: string, child: string): boolean {
  const rel = relative(root, child);
  if (rel === "") return true;
  if (isAbsolute(rel)) return false; // different drive on Windows
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith("../");
}

/** Windows drive letters are case-insensitive; the file system usually is too. */
function samePathCase(p: string): string {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

/**
 * Resolve a caller-supplied path strictly under `root`. Absolute paths, drive
 * letters (`C:` / `C:\`), UNC paths and any `..` segment are refused outright —
 * the caller gets the export root as a sandbox and names a folder inside it,
 * nothing more. Returns the absolute, normalised path.
 */
export function resolveInside(root: string, requested: string, what = "outputDir"): string {
  if (typeof requested !== "string" || requested.length === 0) {
    throw new Error(`invalid params: ${what} must be a non-empty relative path`);
  }
  if (requested.includes("\0")) {
    throw new Error(`invalid params: ${what} contains a NUL byte`);
  }
  // Forward and back slashes both separate on Windows; treat them alike everywhere
  // so "..\\x" cannot slip past a posix-only check.
  const segments = requested.split(/[\\/]+/);
  // A leading slash of either kind means "from the root" whatever the host OS
  // (path.isAbsolute("\\x") is false on Linux, but the caller meant a root
  // path); drive letters and UNC prefixes are refused everywhere for the same
  // reason, so the sandbox behaves the same on the Windows dev box and the
  // Linux CI runner.
  if (isAbsolute(requested) || /^[\\/]/.test(requested) || /^[A-Za-z]:/.test(requested)) {
    throw new Error(`invalid params: ${what} must be relative to the export root, got an absolute path: ${requested}`);
  }
  if (segments.some((s) => s === "..")) {
    throw new Error(`invalid params: ${what} may not contain "..": ${requested}`);
  }
  const absRoot = resolve(root);
  const out = resolve(absRoot, ...segments.filter((s) => s.length > 0 && s !== "."));
  if (!isInside(samePathCase(absRoot), samePathCase(out))) {
    // Belt and braces: the segment checks above should make this unreachable.
    throw new Error(`invalid params: ${what} resolves outside the export root: ${requested}`);
  }
  return out;
}

/** Real path of the deepest existing ancestor of `p` (or `p` itself when it exists). */
async function realExistingAncestor(p: string): Promise<string> {
  let cur = p;
  for (;;) {
    try {
      return await realpath(cur);
    } catch {
      const parent = dirname(cur);
      if (parent === cur) throw new Error(`no existing ancestor for ${p}`);
      cur = parent;
    }
  }
}

/**
 * Refuse to write `target` unless it really lives under `root`: lexically,
 * and after following whatever part of the path already exists (so a
 * symlinked or junctioned directory inside the root pointing elsewhere does
 * not redirect the write). An existing `target` that is itself a symlink is
 * refused too — writeFile would follow it.
 */
export async function assertWritableInside(root: string, target: string, what: string): Promise<void> {
  const absRoot = resolve(root);
  const absTarget = resolve(target);
  if (!isInside(samePathCase(absRoot), samePathCase(absTarget))) {
    throw new Error(`${what} resolves outside ${absRoot}: ${absTarget}`);
  }
  const realRoot = await realpath(absRoot);
  const realAncestor = await realExistingAncestor(absTarget);
  if (!isInside(samePathCase(realRoot), samePathCase(realAncestor))) {
    throw new Error(`${what} escapes ${absRoot} through a symlink: ${absTarget}`);
  }
  try {
    const st = await lstat(absTarget);
    if (st.isSymbolicLink()) throw new Error(`${what} is a symlink; refusing to write through it: ${absTarget}`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

// ---------------------------------------------------------------- models

/** Bytes of a model url: embedded data URI, or a path inside `assetRoot`. */
async function modelBytes(url: string, assetRoot: string | undefined): Promise<Uint8Array> {
  if (DATA_GLB.test(url)) return new Uint8Array(Buffer.from(url.replace(DATA_GLB, ""), "base64"));
  if (/^blob:/i.test(url)) throw new Error("in-memory model (blob: url) — save the scene with the model embedded or in a project first");
  if (/^https?:/i.test(url)) throw new Error("remote model url — download it into the project first");
  if (!assetRoot) throw new Error("project-path model url but no assetRoot configured — embed the model as a data: url");
  // Project paths are relative to the asset root and may not leave it; an
  // absolute path is accepted only when it already points inside the root.
  const absRoot = resolve(assetRoot);
  const path = isAbsolute(url) || /^[A-Za-z]:/.test(url) ? resolve(url) : resolve(absRoot, url);
  if (!isInside(samePathCase(absRoot), samePathCase(path))) {
    throw new Error(`model path is outside the asset root ${absRoot}: ${url}`);
  }
  const realRoot = await realpath(absRoot);
  const realPath = await realpath(path);
  if (!isInside(samePathCase(realRoot), samePathCase(realPath))) {
    throw new Error(`model path escapes the asset root through a symlink: ${url}`);
  }
  return new Uint8Array(await readFile(realPath));
}

// ---------------------------------------------------------------- export

export async function exportGodotProject(
  spec: SceneSpec,
  outputDir: string,
  projectName: string,
  opts: GodotExportOptions = {},
): Promise<GodotExportResult> {
  // Sandbox: the output directory is named by the caller, so it is resolved
  // under the export root (when one is configured) and never outside it.
  const projectDir = opts.exportRoot !== undefined ? resolveInside(opts.exportRoot, outputDir) : resolve(outputDir);
  if (opts.exportRoot !== undefined) await assertWritableInside(opts.exportRoot, projectDir, "outputDir");

  const { text, nodeCount, models } = renderTscn(spec, opts.modelFileName ? { modelFileName: opts.modelFileName } : {});
  await mkdir(projectDir, { recursive: true });
  // The directory now exists: re-check through the real path in case a
  // component of it was a symlink that mkdir happily followed.
  if (opts.exportRoot !== undefined) await assertWritableInside(opts.exportRoot, projectDir, "outputDir");

  const sceneFile = resolve(projectDir, "Main.tscn");
  const projectFile = resolve(projectDir, "project.godot");
  await assertWritableInside(projectDir, sceneFile, "Main.tscn");
  await assertWritableInside(projectDir, projectFile, "project.godot");
  await writeFile(sceneFile, text, "utf-8");
  await writeFile(projectFile, renderProjectGodot(projectName), "utf-8");
  const files = [sceneFile, projectFile];
  const missingModels: { url: string; reason: string }[] = [];
  for (const m of models) {
    try {
      // m.file is derived from entity names in the scene (or a caller hook):
      // it must land inside the project directory, nowhere else.
      const target = resolveInside(projectDir, m.file, `model file ${m.file}`);
      await assertWritableInside(projectDir, target, `model file ${m.file}`);
      const bytes = await modelBytes(m.url, opts.assetRoot);
      await mkdir(dirname(target), { recursive: true });
      await assertWritableInside(projectDir, target, `model file ${m.file}`);
      await writeFile(target, bytes);
      files.push(target);
    } catch (error) {
      missingModels.push({ url: m.url.slice(0, 80), reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { projectDir, sceneFile, nodeCount, files, missingModels };
}
