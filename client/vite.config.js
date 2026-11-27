import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173 },
  // El motor (Pyodide) se carga en tiempo de ejecución desde public/engine.
  worker: { format: 'es' },
  test: { environment: 'node', include: ['test/**/*.test.js'] },
});
