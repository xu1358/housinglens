import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The API runs separately (npm start --prefix server). Proxying /api keeps the
// browser on one origin, so the Express server needs no CORS configuration.
// Set API_URL to point at an API on another port, e.g. API_URL=http://localhost:3001
const apiUrl = process.env.API_URL ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': apiUrl },
  },
  // `npm run preview` serves the production build; it needs the same proxy.
  preview: {
    port: 4173,
    proxy: { '/api': apiUrl },
  },
});
