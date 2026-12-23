import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'server',
          environment: 'node',
          include: ['src/**/*.test.ts'],
          globalSetup: ['src/server/test-helpers/build-cli.ts'],
        },
      },
      {
        plugins: [react()],
        test: {
          name: 'app',
          environment: 'jsdom',
          include: ['app/src/**/*.test.{ts,tsx}'],
          setupFiles: ['app/src/test-setup.ts'],
        },
      },
    ],
  },
});
