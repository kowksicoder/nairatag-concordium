import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Keep the local Testnet deployment helper isolated from the full app's
// dependency scan, which exceeds this workstation's available memory.
export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    noDiscovery: true,
    include: [],
  },
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
  },
});
