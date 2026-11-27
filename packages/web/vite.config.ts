import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// HTTPS, COOP/COEP headers and the API/WebSocket proxy are added in M2.3.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
  },
});
