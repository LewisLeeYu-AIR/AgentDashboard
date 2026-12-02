import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// /api 代理到本机 core 实例（docs/02 §6）。core 默认监听 8642，
// 被占用时回退随机端口（实际端口以 %APPDATA%/AgentDashboard/runtime.json 为准）。
// 需先启动 core：npm run dev:core（或 npm run serve）。
const corePort = Number(process.env.AGENTDASH_CORE_PORT) || 8642;

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': { target: `http://127.0.0.1:${corePort}`, changeOrigin: false },
    },
  },
  build: {
    // 与 core 产物分开：dist/web 给浏览器模式托管，dist/core 是 Node 服务
    outDir: 'dist/web',
  },
});
