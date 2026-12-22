import { useEffect, useRef, useState } from 'react';
import { conversationService, MessageSearchHit } from '@/services/api/conversation.service';

// Typing pauses this long before asking the server
export const SEARCH_DELAY_MS = 300;

export interface MessageSearchResults {
  query: string;
  hits: MessageSearchHit[];
  hasMore: boolean;
}

/**
 * Search inside one conversation (GET /conversation/:id/messages/search): asks SEARCH_DELAY_MS after
 * the text stops changing, drops answers to older queries, `loadMore` reads the next 20 (beforeSeq).
 * Key the caller by conversationId: the state belongs to one conversation.
 */
export function useMessageSearch(conversationId: string) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MessageSearchResults | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Grows with every request; an answer to an older one is dropped
  const requestRef = useRef(0);

  const run = async (q: string, beforeSeq?: number) => {
    const id = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await conversationService.searchMessages(conversationId, q, beforeSeq);
      if (id !== requestRef.current) return;
      setResults((prev) => ({
        query: q,
        hits: beforeSeq !== undefined && prev?.query === q ? [...prev.hits, ...data.messages] : data.messages,
        hasMore: data.hasMore,
      }));
    } catch (err: unknown) {
      if (id !== requestRef.current) return;
      const apiErr = err as { response?: { data?: { message?: string } } };
      setError(apiErr?.response?.data?.message || 'Không thể tìm tin nhắn');
    } finally {
      if (id === requestRef.current) setLoading(false);
    }
  };

  // New text: ask again after a short pause (empty: clear)
  useEffect(() => {
    const q = query.trim();
    const timer = setTimeout(
      () => {
        if (!q) {
          requestRef.current++;
          setResults(null);
          setLoading(false);
          setError(null);
          return;
        }
        void run(q);
      },
      q ? SEARCH_DELAY_MS : 0
    );
    return () => clearTimeout(timer);
    // run reads only conversationId, which keys the caller
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const last = results?.hits[results.hits.length - 1];
  const loadMore = () => {
    if (results?.hasMore && last && !loading) void run(results.query, last.seq);
  };

  return { query, setQuery, results, loading, error, clearError: () => setError(null), loadMore };
}
