'use client';

import React, { useEffect, useRef } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import { useMessageSearch } from '@/hooks/use-message-search';
import { highlightParts } from '@/lib/fold-text';
import { formatListTime } from '@/lib/utils';
import { InlineError } from '@/components/ui/InlineError';

interface MessageSearchProps {
  conversationId: string;
  nameOf: (userId: string) => string;
  // A result was picked: show that message (the panel closes)
  onJump: (messageId: string, seq?: number) => void;
  onClose: () => void;
}

// The server refuses longer queries
const MAX_QUERY = 100;

/**
 * Search inside the open conversation (server: case and accents ignored, revoked and system messages
 * skipped), newest first, 20 at a time ("Xem thêm"). The match is marked in each result; text only.
 */
export const MessageSearch: React.FC<MessageSearchProps> = ({ conversationId, nameOf, onJump, onClose }) => {
  const { query, setQuery, results, loading, error, clearError, loadMore } = useMessageSearch(conversationId);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div className="shrink-0 border-b border-line bg-surface" role="search">
      <div className="flex items-center gap-2 px-3 sm:px-4 py-2">
        <Search className="w-4 h-4 text-fg-muted shrink-0" aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          value={query}
          maxLength={MAX_QUERY}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onClose()}
          placeholder="Tìm trong cuộc trò chuyện…"
          aria-label="Tìm trong cuộc trò chuyện"
          className="min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-fg-muted outline-none"
        />
        {loading && <Loader2 className="w-4 h-4 text-fg-muted animate-spin shrink-0" aria-label="Đang tìm" />}
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-lg text-fg-muted hover:text-fg hover:bg-surface-2 transition-colors shrink-0"
          aria-label="Đóng tìm kiếm"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <InlineError message={error} onDismiss={clearError} className="mx-3 mb-2" />

      {results && (
        <div className="max-h-72 overflow-y-auto border-t border-line">
          {results.hits.length === 0 ? (
            <p className="px-4 py-3 text-xs text-fg-muted">Không có tin nhắn nào khớp</p>
          ) : (
            <ul aria-label="Kết quả tìm kiếm">
              {results.hits.map((hit) => (
                <li key={hit._id}>
                  <button
                    type="button"
                    onClick={() => onJump(hit._id, hit.seq)}
                    className="w-full text-left px-4 py-2 hover:bg-surface-2 transition-colors"
                  >
                    <span className="flex items-center justify-between gap-2 text-[11px] text-fg-muted">
                      <span className="font-semibold truncate">{nameOf(hit.senderId)}</span>
                      <span className="shrink-0">{formatListTime(hit.createdAt)}</span>
                    </span>
                    <span className="block text-xs text-fg line-clamp-2 break-words">
                      {highlightParts(hit.content ?? '', results.query).map((part, i) =>
                        part.match ? (
                          <mark key={i} className="bg-accent-soft text-fg rounded-sm">
                            {part.text}
                          </mark>
                        ) : (
                          <React.Fragment key={i}>{part.text}</React.Fragment>
                        )
                      )}
                      {hit.attachmentCount > 0 && (
                        <span className="text-fg-muted"> · {hit.attachmentCount} tệp</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {results.hasMore && (
            <button
              type="button"
              onClick={loadMore}
              disabled={loading}
              className="w-full px-4 py-2 text-xs font-semibold text-accent hover:bg-surface-2 transition-colors disabled:opacity-50"
            >
              Xem thêm
            </button>
          )}
        </div>
      )}
    </div>
  );
};
