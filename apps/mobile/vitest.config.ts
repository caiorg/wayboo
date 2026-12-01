import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Mesmo alias do tsconfig (`@/*` → `src/*`), para testar módulos que importam por ele.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
});
