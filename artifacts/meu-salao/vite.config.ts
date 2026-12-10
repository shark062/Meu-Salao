import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: 'dist' },
  server: {
    port: 5173,
    proxy: { '/api': process.env.VITE_API_PROXY || 'http://127.0.0.1:8080' },
  },
  preview: {
    port: 4173,
    proxy: { '/api': process.env.VITE_API_PROXY || 'http://127.0.0.1:8080' },
  },
});
