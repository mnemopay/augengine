import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import { handleDetectiveApi } from "./server/chat-api.js";

/** The app version (package.json), used to ask for a rating at most once per version. Keep it in step with the Xcode marketing version. */
const APP_VERSION = (JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string }).version;

/** Serves the dialogue API from Vite (dev and preview) so the key stays server-side. */
function detectiveApi(): Plugin {
  const mount = (server: { middlewares: { use: (fn: (req: any, res: any, next: () => void) => void) => void } }) => {
    server.middlewares.use((req, res, next) => {
      handleDetectiveApi(req, res)
        .then((handled) => {
          if (!handled) next();
        })
        .catch(next);
    });
  };
  return {
    name: "detective-api",
    configureServer: mount,
    configurePreviewServer: mount,
  };
}

export default defineConfig({
  base: process.env.DETECTIVE_BASE || "/",
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  plugins: [detectiveApi()],
  build: { target: "es2022", chunkSizeWarningLimit: 2000 },
});
