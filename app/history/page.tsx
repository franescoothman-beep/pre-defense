import type { Metadata } from 'next';
import HistoryClient from './HistoryClient';

// 服务端壳只负责页面元信息；数据读取与渲染在 HistoryClient（只读、无需模型）。
export const metadata: Metadata = {
  title: '质询记录 · 预演',
  description: '回到这台设备保存的预演报告，或继续一场还没答完的预演。',
};

export default function HistoryPage() {
  return <HistoryClient />;
}
