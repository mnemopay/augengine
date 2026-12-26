/// <reference types="vite/client" />
/**
 * Where the dialogue API lives. In the browser it is same-origin (""). The
 * native app shells are served from capacitor://localhost, so their build
 * sets VITE_DETECTIVE_API=https://augengine.com and the server allows that
 * origin (server/chat-api.ts CORS_ORIGINS).
 */
export const API_BASE: string = (import.meta.env.VITE_DETECTIVE_API ?? "").replace(/\/+$/, "");
