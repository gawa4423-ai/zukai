import { defineConfig } from 'vite';

// Tauri が使うポートに固定する
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ['VITE_', 'TAURI_'],
  build: { target: 'safari15', outDir: 'dist' },
});
