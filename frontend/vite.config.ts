import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import {circleBrowserJwt} from "./build/circleBrowserJwt.ts";
import { bundleInventory } from "./build/bundleInventory.ts";

export default defineConfig({
  plugins: [circleBrowserJwt(), react(), bundleInventory()],
  resolve: { alias: { buffer: "buffer/" } },
  define: { global: "globalThis" },
  // Discover lazy wallet dependencies at server startup, so the first wallet
  // action does not force Vite to reload the page and discard pending state.
  optimizeDeps:{include:["@reown/appkit","@reown/appkit/networks","@reown/appkit-adapter-ethers","viem/op-stack","viem/chains"]},
  build:{manifest:true,rollupOptions:{input:{app:"index.html",fallback:"fallback.html"}}},
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:4000",
        changeOrigin: true,
      },
      "/health": {
        target: "http://localhost:4000",
        changeOrigin: true,
      },
    },
  },
});
