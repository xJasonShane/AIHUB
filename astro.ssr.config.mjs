import base from './astro.config.mjs';
import node from '@astrojs/node';

/**
 * SSR 部署用配置：仅用于 TRAE 的 Node 站点部署，静态构建仍使用 astro.config.mjs。
 * standalone 模式由 Astro 自带 Node 服务在 PORT/HOST 上监听，供云端 run.sh 直接启动。
 */
export default {
  ...base,
  output: 'server',
  adapter: node({ mode: 'standalone' }),
};
