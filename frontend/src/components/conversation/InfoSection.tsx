'use client';

import React, { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';

interface InfoSectionProps {
  title: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}

// One block of the conversation info panel: a title that folds / unfolds its content
export const InfoSection: React.FC<InfoSectionProps> = ({ title, children, defaultOpen = true }) => {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  return (
    <section className="border-t-[6px] border-surface-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={bodyId}
        className="w-full flex items-center justify-between gap-2 px-4 py-3 text-sm font-bold text-fg hover:bg-surface-2/60 transition-colors"
      >
        <span className="min-w-0 truncate text-left">{title}</span>
        <ChevronDown
          className={`w-4 h-4 shrink-0 text-fg-muted transition-transform ${open ? '' : '-rotate-90'}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div id={bodyId} className="px-4 pb-4">
          {children}
        </div>
      )}
    </section>
  );
};
