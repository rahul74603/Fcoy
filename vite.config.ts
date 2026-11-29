// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],

  optimizeDeps: {
    include: [
      '@tensorflow/tfjs',
      '@tensorflow/tfjs-backend-webgl',
      '@tensorflow/tfjs-backend-cpu',
      '@tensorflow-models/universal-sentence-encoder',
    ],
  },

  build: {
    // L2 (2026-11-29): the production bundle was a single ~2.9 MB JS chunk
    // (gzip ~690 kB) with a Vite chunk-size warning. Split the biggest
    // vendors into their own chunks so the entry chunk shrinks and browsers
    // can cache vendors separately. This alone does NOT fully fix the
    // 2.9 MB chunk: src/App.tsx still statically imports all 61 routes
    // (no React.lazy anywhere), so route-level code-splitting is still
    // needed — that lives in src/App.tsx, outside this workstream's files,
    // and was deliberately left for the src owner / coordinator to decide.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('node_modules/firebase')) return 'vendor-firebase';
          if (id.includes('node_modules/recharts')) return 'vendor-recharts';
          if (id.includes('node_modules/@tensorflow')) return 'vendor-tfjs';
          if (id.includes('node_modules/jspdf')) return 'vendor-jspdf';
          if (id.includes('node_modules/react-router')) return 'vendor-router';
          if (id.includes('node_modules/lucide-react')) return 'vendor-icons';
          if (
            id.includes('node_modules/react-dom') ||
            id.includes('node_modules/react/') ||
            id.includes('node_modules/scheduler')
          )
            return 'vendor-react';
          return undefined;
        },
      },
    },
  },

  server: {
    // Arena live preview host (*.e2b.app) allow karo
    allowedHosts: ['.e2b.app', 'localhost'],
    headers: {
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Opener-Policy': 'same-origin',
    },
  },
});
