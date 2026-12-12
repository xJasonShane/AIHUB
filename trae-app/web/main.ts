import { mountApp } from '@byted-trae/trae-app-kit/web';
import { stateSchema } from '../shared/schema.js';

/**
 * 薄壳页面：宿主连接保持不变，业务界面直接嵌入已上线的原站，
 * 避免重写 UI 导致原有页面与交互变化。
 */
const app = mountApp({
  name: 'aihub',
  state: stateSchema,
  render() {
    // 原站自行渲染，这里不需要根据状态重绘。
  },
});

app.ready.catch(() => {
  const fallback = document.querySelector<HTMLElement>('#fallback');
  if (fallback) {
    fallback.style.display = 'flex';
  }
});

// 原站若因安全策略拒绝被嵌入，给出可点击的兜底入口。
const frame = document.querySelector<HTMLIFrameElement>('#site');
frame?.addEventListener('error', () => {
  const fallback = document.querySelector<HTMLElement>('#fallback');
  if (fallback) {
    fallback.style.display = 'flex';
  }
});
