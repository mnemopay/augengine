/**
 * The suspects' in-world portraits: each suspect is a framed painting in the
 * interview room, textured with the same noir portrait the dialogue panel
 * shows. The canvas is a unit quad built here (no .glb to fetch) and
 * registered under the key a `{ kind: "gltf", url }` mesh resolves to; its
 * base-colour texture is the portrait WebP for the suspect's current mood,
 * swapped in place when the rules change their mood.
 */
import type { LiveRenderer } from "@mnemopay/augengine/runtime/live";

/** Renderer mesh key for a `{ kind: "gltf", url, primitiveIndex: 0 }` geometry. */
export const canvasMeshKey = (url: string): string => `gltf:${url}#0`;

/**
 * Unit square in the XY plane, centred on the origin, facing +Z, wound
 * counter-clockwise from the front (the renderer culls back faces). UVs
 * follow glTF: (0,0) is the top-left of the image, so the portrait hangs
 * the right way up.
 */
export function unitCanvas(): { vertices: Float32Array; indices: Uint32Array; vertexCount: number; indexCount: number } {
  // x, y, z, nx, ny, nz, u, v
  const vertices = new Float32Array([
    -0.5, 0.5, 0, 0, 0, 1, 0, 0,
    0.5, 0.5, 0, 0, 0, 1, 1, 0,
    0.5, -0.5, 0, 0, 0, 1, 1, 1,
    -0.5, -0.5, 0, 0, 0, 1, 0, 1,
  ]);
  const indices = new Uint32Array([0, 3, 2, 0, 2, 1]);
  return { vertices, indices, vertexCount: 4, indexCount: 6 };
}

/** Register the canvas quad for one suspect. Idempotent per key on the caller's side. */
export function uploadCanvas(renderer: Pick<LiveRenderer, "uploadMesh">, url: string): void {
  renderer.uploadMesh(canvasMeshKey(url), unitCanvas(), 8);
}

/**
 * Paint a portrait onto a registered canvas. Re-uploading replaces the
 * previous texture, which is how the painting changes expression.
 */
export async function paintCanvas(renderer: Pick<LiveRenderer, "uploadPbrTextures">, url: string, imageUrl: string): Promise<boolean> {
  return renderer.uploadPbrTextures(canvasMeshKey(url), { baseColor: { uri: imageUrl } });
}
