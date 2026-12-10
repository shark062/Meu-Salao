import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: 'dist',
    rollupOptions: {
      output: {
        // Vendor estável em chunk próprio: muda só quando a dependência muda,
        // então o navegador reaproveita do cache entre deploys do app.
        // Páginas já são chunks por rota via React.lazy (App.tsx).
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'vendor';
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: { '/api': process.env.VITE_API_PROXY || 'http://127.0.0.1:8080' },
  },
  preview: {
    port: 4173,
    proxy: { '/api': process.env.VITE_API_PROXY || 'http://127.0.0.1:8080' },
  },
});
