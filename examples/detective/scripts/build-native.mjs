// Web build for the native shells (Capacitor): served from the app bundle at
// "/", dialogue API on augengine.com. Then `npx cap sync ios` copies dist/ into
// the Xcode project (on a Mac, or in .github/workflows/ios-detective.yml).
//
//   node scripts/build-native.mjs                 # API = https://augengine.com
//   DETECTIVE_API=https://staging.example node scripts/build-native.mjs
import { execSync } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const api = (process.env.DETECTIVE_API || "https://augengine.com").replace(/\/+$/, "");
execSync("npx vite build", {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, DETECTIVE_BASE: "/", VITE_DETECTIVE_API: api },
});
const index = join(root, "dist", "index.html");
if (!existsSync(index)) throw new Error("vite build produced no dist/index.html");
// The witness-encounter builder is a web-only demo (an open text surface, off-genre); it does not ship in the app.
// main.ts also hides its link when running natively.
rmSync(join(root, "dist", "encounter.html"), { force: true });
console.log(`native web build ready: dist/ (API ${api}, index ${statSync(index).size} B)`);
