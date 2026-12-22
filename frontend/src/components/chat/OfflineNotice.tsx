'use client';

import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnline } from '@/hooks/use-online';

// Above the composer while the browser is offline: messages written now wait and go out by themselves
export const OfflineNotice: React.FC = () => {
  if (useOnline()) return null;
  return (
    <div
      role="status"
      className="mx-4 mb-1 flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-1.5 text-xs font-medium text-fg-muted border border-line shrink-0"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      Đang ngoại tuyến. Tin nhắn sẽ tự gửi khi có mạng lại (trong 15 phút).
    </div>
  );
};
