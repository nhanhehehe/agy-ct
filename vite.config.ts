import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import path from "node:path";
import fs from "node:fs";

export default defineConfig({
  root: path.resolve(__dirname, "src/ui"),
  plugins: [
    viteSingleFile(),
    {
      name: "rename-to-app-html",
      closeBundle() {
        const distDir = path.resolve(__dirname, "dist");
        const indexPath = path.join(distDir, "index.html");
        const appPath = path.join(distDir, "app.html");
        if (fs.existsSync(indexPath)) {
          fs.renameSync(indexPath, appPath);
        }
      },
    },
  ],
  build: {
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: false,
    minify: true,
    assetsInlineLimit: 100_000_000,
    rollupOptions: {
      input: path.resolve(__dirname, "src/ui/index.html"),
    },
  },
});
