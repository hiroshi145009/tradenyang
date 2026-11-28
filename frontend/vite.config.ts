import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '..', 'PORT');
  return { server: { proxy: { '/api': 'http://127.0.0.1:' + (process.env.PORT ?? env.PORT ?? 3001) } } };
});
