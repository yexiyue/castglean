import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import tailwind from "@tailwindcss/vite";
export default defineConfig({
  site: "https://yexiyue.github.io",
  base: "/taletwill/",
  trailingSlash: "always",
  integrations: [react()],
  vite: { plugins: [tailwind()] },
});
