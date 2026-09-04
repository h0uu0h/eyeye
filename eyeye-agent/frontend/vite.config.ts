import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5178,
    strictPort: true,
    proxy: {
      "/chat": "http://127.0.0.1:8000",
      "/conversations": "http://127.0.0.1:8000",
      "/dashboard": "http://127.0.0.1:8000",
      "/health": "http://127.0.0.1:8000",
      "/loop": "http://127.0.0.1:8000"
    }
  },
  build: {
    outDir: "../app/static",
    emptyOutDir: true
  }
});
