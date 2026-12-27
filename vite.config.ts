// @ts-expect-error type error without @types/node package
import process from "node:process";
import { lingui } from "@lingui/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  define: {
    "import.meta.env.TALETWILL_UPDATE_CHANNEL": JSON.stringify(
      process.env.TALETWILL_UPDATE_CHANNEL === "candidate"
        ? "candidate"
        : process.env.TALETWILL_UPDATE_CHANNEL === "stable"
          ? "stable"
          : "",
    ),
  },
  build: {
    sourcemap: process.env.TALETWILL_RELEASE_MAPS === "1" ? "hidden" : false,
  },
  optimizeDeps: {
    // Keep generated Rust docs out of dependency discovery.
    entries: ["index.html"],
    // Load shared controls together so opening a lazy route cannot replace
    // React's optimized module graph underneath the running WebView.
    include: [
      "@base-ui/react/alert-dialog",
      "@base-ui/react/collapsible",
      "@base-ui/react/combobox",
      "@base-ui/react/dialog",
      "@base-ui/react/menu",
      "@base-ui/react/popover",
      "@base-ui/react/progress",
      "@base-ui/react/select",
      "@base-ui/react/slider",
      "@base-ui/react/tabs",
      "@base-ui/react/tooltip",
      "@lobehub/icons",
    ],
  },
  resolve: {
    alias: {
      "@": "/src",
    },
  },
  plugins: [
    tailwindcss(),
    // 必须位于 react 插件之前：文件路由代码生成要在 React 编译前完成
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    lingui({ macroTransform: true }),
  ],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
