import { defineMiddleware } from 'astro:middleware';
import { refreshSiteData } from './lib/data';

/**
 * SSR 部署时在每个页面请求前拉取最新采集数据；
 * 静态构建时 refreshSiteData 直接返回，不产生任何网络请求。
 */
export const onRequest = defineMiddleware(async (_context, next) => {
  await refreshSiteData();
  return next();
});
