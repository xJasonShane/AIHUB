import base from './astro.config.mjs';
import node from '@astrojs/node';

/**
 * SSR 部署用配置：仅用于 TRAE 的 Node 站点部署，静态构建仍使用 astro.config.mjs。
 */
export default {
  ...base,
  output: 'server',
  adapter: node({ mode: 'middleware' }),
};
