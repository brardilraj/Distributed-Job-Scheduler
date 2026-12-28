import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig(({ command, mode }) => {
  // Not for builds: loadEnv also applies NODE_ENV=development from .env, which
  // would put the development version of React into the bundle.
  const env = command === "serve" ? loadEnv(mode, path("../.."), "API_") : {};
  const target = `http://localhost:${env.API_PORT || 3001}`;
  return {
    plugins: [react()],
    // The source, because the shared package is compiled for Node.
    resolve: { alias: { "@job-scheduler/shared": path("../shared/src/index.ts") } },
    server: {
      port: 5173,
      proxy: { "/api": target, "/ws": { target, ws: true } },
    },
  };
});
