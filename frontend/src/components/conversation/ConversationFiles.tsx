'use client';

import React from 'react';
import { ArrowLeft, Download, FileText, Loader2, Music, Play } from 'lucide-react';
import type { AttachmentGroup, ConversationFile } from '@/types/conversation';
import type { useConversationFiles } from '@/hooks/use-conversation-files';
import { formatBytes } from '@/components/chat/MessageAttachments';
import { isStoredFileUrl } from '@/lib/conversation-files';
import { formatDate } from '@/lib/utils';
import { InlineError } from '@/components/ui/InlineError';

export type FilesHandle = ReturnType<typeof useConversationFiles>;

// What the panel shows before "Xem tất cả"
export const MEDIA_PREVIEW = 8;
export const FILE_PREVIEW = 4;

const EMPTY_TEXT: Record<AttachmentGroup, string> = {
  media: 'Chưa có ảnh hoặc video nào.',
  file: 'Chưa có tệp nào.',
};

export const GROUP_TITLE: Record<AttachmentGroup, string> = {
  media: 'Ảnh/Video',
  file: 'File',
};

const itemKey = (item: ConversationFile, i: number) => `${item.messageId}-${i}`;

// Images open the viewer, videos jump to their message
const MediaGrid: React.FC<{
  items: ConversationFile[];
  onOpenImage: (url: string, name: string) => void;
  onJump: (item: ConversationFile) => void;
}> = ({ items, onOpenImage, onJump }) => (
  <ul className="grid grid-cols-4 gap-1" aria-label="Ảnh và video">
    {items.map((item, i) => {
      const { attachment } = item;
      const usable = isStoredFileUrl(attachment.url);
      return (
        <li key={itemKey(item, i)}>
          <button
            type="button"
            disabled={!usable}
            onClick={() => (attachment.kind === 'image' ? onOpenImage(attachment.url, attachment.name) : onJump(item))}
            className="relative block w-full aspect-square overflow-hidden rounded-lg bg-surface-2 hover:opacity-90 transition-opacity"
            title={attachment.name}
            aria-label={attachment.kind === 'image' ? `Xem ảnh ${attachment.name}` : `Mở video ${attachment.name}`}
          >
            {usable && attachment.kind === 'image' && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={attachment.url} alt="" loading="lazy" className="h-full w-full object-cover" />
            )}
            {usable && attachment.kind === 'video' && (
              <>
                <video
                  src={attachment.url}
                  preload="metadata"
                  muted
                  playsInline
                  className="h-full w-full object-cover bg-black pointer-events-none"
                />
                <span className="absolute inset-0 flex items-center justify-center" aria-hidden="true">
                  <span className="w-7 h-7 rounded-full bg-black/55 text-white flex items-center justify-center">
                    <Play className="w-3.5 h-3.5 ml-0.5" />
                  </span>
                </span>
              </>
            )}
          </button>
        </li>
      );
    })}
  </ul>
);

// Documents and audio: name, size and day; the link downloads / opens the stored file
const FileRows: React.FC<{ items: ConversationFile[] }> = ({ items }) => (
  <ul className="space-y-1 -mx-2" aria-label="Tệp">
    {items.map((item, i) => {
      const { attachment } = item;
      const href = isStoredFileUrl(attachment.url) ? attachment.url : undefined;
      const Icon = attachment.kind === 'audio' ? Music : FileText;
      return (
        <li key={itemKey(item, i)}>
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={`flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-surface-2 transition-colors ${
              href ? '' : 'pointer-events-none opacity-60'
            }`}
            title={attachment.name}
          >
            <span className="w-9 h-9 shrink-0 rounded-lg bg-accent-soft text-accent flex items-center justify-center">
              <Icon className="w-4.5 h-4.5" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-semibold text-fg">{attachment.name}</span>
              <span className="block text-[11px] text-fg-muted">
                {formatBytes(attachment.bytes)} · {formatDate(item.createdAt)}
              </span>
            </span>
            {href && <Download className="w-4 h-4 shrink-0 text-fg-muted" aria-hidden="true" />}
          </a>
        </li>
      );
    })}
  </ul>
);

const Status: React.FC<{ files: FilesHandle; group: AttachmentGroup }> = ({ files, group }) => {
  if (files.loading) {
    return (
      <div className="flex justify-center py-3">
        <Loader2 className="w-4 h-4 animate-spin text-primary" aria-label="Đang tải" />
      </div>
    );
  }
  if (files.error && files.items.length === 0) {
    return (
      <div className="space-y-2">
        <InlineError message={files.error} />
        <button
          type="button"
          onClick={files.retry}
          className="w-full min-h-9 rounded-xl bg-surface-2 hover:bg-line text-xs font-semibold text-fg"
        >
          Thử lại
        </button>
      </div>
    );
  }
  if (files.items.length === 0) return <p className="text-xs text-fg-muted">{EMPTY_TEXT[group]}</p>;
  return null;
};

interface FilesListProps {
  group: AttachmentGroup;
  files: FilesHandle;
  onOpenImage: (url: string, name: string) => void;
  onJump: (item: ConversationFile) => void;
}

// Section body in the panel: the newest few, then "Xem tất cả"
export const FilesPreview: React.FC<FilesListProps & { onShowAll: () => void }> = ({
  group,
  files,
  onOpenImage,
  onJump,
  onShowAll,
}) => {
  const status = <Status files={files} group={group} />;
  if (files.loading || files.items.length === 0) return status;
  const limit = group === 'media' ? MEDIA_PREVIEW : FILE_PREVIEW;
  const shown = files.items.slice(0, limit);
  return (
    <div className="space-y-3">
      {group === 'media' ? <MediaGrid items={shown} onOpenImage={onOpenImage} onJump={onJump} /> : <FileRows items={shown} />}
      {(files.items.length > limit || files.hasMore) && (
        <button
          type="button"
          onClick={onShowAll}
          className="w-full min-h-9 rounded-xl bg-surface-2 hover:bg-line text-xs font-semibold text-fg"
        >
          Xem tất cả
        </button>
      )}
    </div>
  );
};

// "Xem tất cả": every file loaded so far, older pages on demand; replaces the panel body
export const FilesAllView: React.FC<FilesListProps & { onBack: () => void }> = ({
  group,
  files,
  onOpenImage,
  onJump,
  onBack,
}) => (
  <div className="flex-1 min-h-0 flex flex-col">
    <div className="px-2 py-2 flex items-center gap-1 border-b border-line shrink-0">
      <button
        type="button"
        onClick={onBack}
        className="p-2 rounded-xl text-fg-muted hover:text-fg hover:bg-surface-2"
        aria-label="Quay lại thông tin"
      >
        <ArrowLeft className="w-4 h-4" aria-hidden="true" />
      </button>
      <h4 className="text-sm font-bold text-fg">{GROUP_TITLE[group]}</h4>
    </div>
    <div className="flex-1 overflow-y-auto p-4 space-y-3">
      <Status files={files} group={group} />
      {files.items.length > 0 &&
        (group === 'media' ? (
          <MediaGrid items={files.items} onOpenImage={onOpenImage} onJump={onJump} />
        ) : (
          <FileRows items={files.items} />
        ))}
      {files.items.length > 0 && <InlineError message={files.error} />}
      {files.hasMore && (
        <button
          type="button"
          onClick={() => void files.loadMore()}
          disabled={files.loadingMore}
          className="w-full min-h-9 rounded-xl bg-surface-2 hover:bg-line text-xs font-semibold text-fg flex items-center justify-center gap-1.5 disabled:opacity-60"
        >
          {files.loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
          Tải thêm
        </button>
      )}
    </div>
  </div>
);
