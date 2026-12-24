'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, MessageCircle, MoreHorizontal, Phone, Search, User, UserMinus, Users, Video } from 'lucide-react';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { UserBasicInfo } from '@/types/user';
import type { CallMedia } from '@/types/call';
import { InlineError } from '@/components/ui/InlineError';
import { formatLastSeen, newestTime } from '@/lib/last-seen';
import { foldText } from '@/lib/fold-text';
import { useNow } from '@/hooks/use-now';
import { useOpenProfile } from '@/components/profile/UserProfileContext';

interface FriendsTabProps {
  friends: UserBasicInfo[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  // Online friends (usePresence)
  onlineIds?: Set<string>;
  // Offline times heard over the socket this session (newer than the list's lastSeenAt)
  lastSeenById?: Record<string, string>;
  onStartChat: (user: UserBasicInfo) => void;
  // "Gọi thoại" / "Gọi video" from the ⋯ menu; absent = not shown
  onCall?: (user: UserBasicInfo, media: CallMedia) => void;
  callBusy?: boolean;
  // Asks for confirmation (ContactsView); nothing is removed here
  onRemoveFriend: (friendId: string) => void;
  onFindFriends: () => void;
  // Action errors by friend id (ContactsView)
  rowErrors: Record<string, string>;
  onDismissError: (id: string) => void;
}

const nameOf = (user: UserBasicInfo) => user.displayName || user.username || '';

// ⋯ of one friend: Xem thông tin, Gọi thoại, Gọi video, Hủy kết bạn. Closes on a choice,
// a click elsewhere or Escape.
const FriendMenu: React.FC<{
  friend: UserBasicInfo;
  onOpenProfile: () => void;
  onCall?: (media: CallMedia) => void;
  callBusy: boolean;
  onRemove: () => void;
}> = ({ friend, onOpenProfile, onCall, callBusy, onRemove }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  const item = 'w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-left disabled:opacity-50';

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Thêm"
        aria-label={`Thêm thao tác với ${nameOf(friend)}`}
        className="p-2.5 rounded-xl text-fg-muted hover:text-fg hover:bg-surface-2 transition-colors"
      >
        <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label={`Thao tác với ${nameOf(friend)}`}
          className="absolute right-0 top-full mt-1 z-20 w-44 p-1 rounded-xl bg-surface border border-line shadow-xl"
        >
          <button type="button" role="menuitem" onClick={choose(onOpenProfile)} className={`${item} text-fg hover:bg-surface-2`}>
            <User className="w-4 h-4 text-fg-muted" aria-hidden="true" /> Xem thông tin
          </button>
          {onCall && (
            <>
              <button
                type="button"
                role="menuitem"
                disabled={callBusy}
                onClick={choose(() => onCall('audio'))}
                className={`${item} text-fg hover:bg-surface-2`}
              >
                <Phone className="w-4 h-4 text-fg-muted" aria-hidden="true" /> Gọi thoại
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={callBusy}
                onClick={choose(() => onCall('video'))}
                className={`${item} text-fg hover:bg-surface-2`}
              >
                <Video className="w-4 h-4 text-fg-muted" aria-hidden="true" /> Gọi video
              </button>
            </>
          )}
          <button type="button" role="menuitem" onClick={choose(onRemove)} className={`${item} text-danger hover:bg-danger-soft`}>
            <UserMinus className="w-4 h-4" aria-hidden="true" /> Hủy kết bạn
          </button>
        </div>
      )}
    </div>
  );
};

/**
 * Friend list: filter by name / @username, "Đang hoạt động" first, then everyone by name.
 * A row opens the profile card; "Nhắn tin" and ⋯ (profile, calls, remove) beside it.
 */
export const FriendsTab: React.FC<FriendsTabProps> = ({
  friends,
  loading,
  error,
  onRetry,
  onlineIds,
  lastSeenById,
  onStartChat,
  onCall,
  callBusy = false,
  onRemoveFriend,
  onFindFriends,
  rowErrors,
  onDismissError,
}) => {
  const now = useNow();
  const openProfile = useOpenProfile();
  const [filter, setFilter] = useState('');

  const { online, all } = useMemo(() => {
    const query = foldText(filter.trim());
    const matching = friends
      .filter((f) => !query || foldText(`${f.displayName ?? ''} ${f.username ?? ''}`).includes(query))
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'vi', { sensitivity: 'base' }));
    return { online: matching.filter((f) => onlineIds?.has(f._id)), all: matching };
  }, [friends, filter, onlineIds]);

  const row = (friend: UserBasicInfo, section: string) => {
    const isOnline = !!onlineIds?.has(friend._id);
    const seen = isOnline ? null : formatLastSeen(newestTime(lastSeenById?.[friend._id], friend.lastSeenAt), now);
    const parts = [friend.username ? `@${friend.username}` : null, seen].filter(Boolean);
    return (
      <li key={`${section}-${friend._id}`}>
        <div className="flex items-center gap-1 p-1.5 pr-2 rounded-xl bg-surface border border-line hover:border-primary/40 transition-colors">
          <button
            type="button"
            onClick={() => openProfile(friend._id)}
            aria-label={`Xem thông tin ${nameOf(friend)}`}
            className="flex-1 min-w-0 flex items-center gap-3 p-1.5 rounded-lg text-left"
          >
            <UserAvatar src={friend.avatarUrl} name={nameOf(friend)} size="md" status="online" showStatus={isOnline} />
            <span className="min-w-0">
              <span className="block font-semibold text-sm text-fg truncate">{nameOf(friend)}</span>
              {parts.length > 0 && <span className="block text-xs text-fg-muted truncate">{parts.join(' · ')}</span>}
            </span>
          </button>
          <button
            type="button"
            onClick={() => onStartChat(friend)}
            title="Nhắn tin"
            aria-label={`Nhắn tin với ${nameOf(friend)}`}
            className="p-2.5 rounded-xl bg-accent-soft text-accent hover:bg-primary hover:text-on-primary transition-colors"
          >
            <MessageCircle className="w-4 h-4" aria-hidden="true" />
          </button>
          <FriendMenu
            friend={friend}
            onOpenProfile={() => openProfile(friend._id)}
            onCall={onCall ? (media) => onCall(friend, media) : undefined}
            callBusy={callBusy}
            onRemove={() => onRemoveFriend(friend._id)}
          />
        </div>
        <InlineError message={rowErrors[friend._id]} onDismiss={() => onDismissError(friend._id)} className="mt-1" />
      </li>
    );
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-5 h-5 animate-spin text-primary" aria-hidden="true" />
        <span className="ml-2 text-xs text-fg-muted">Đang tải...</span>
      </div>
    );
  }
  if (error) {
    return (
      <div className="text-center py-12 text-danger text-xs" role="alert">
        <p>{error}</p>
        <button onClick={onRetry} className="mt-2 min-h-9 px-3 rounded-xl font-semibold text-accent hover:bg-accent-soft">
          Thử lại
        </button>
      </div>
    );
  }
  if (friends.length === 0) {
    return (
      <div className="text-center py-12 text-fg-muted">
        <Users className="w-8 h-8 mx-auto mb-3 opacity-50" aria-hidden="true" />
        <p className="text-sm font-medium text-fg">Chưa có bạn bè nào</p>
        <p className="text-xs mt-1">Hãy tìm và kết bạn với người dùng khác</p>
        <button
          onClick={onFindFriends}
          className="mt-3 min-h-10 px-4 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold transition-colors"
        >
          Tìm bạn bè
        </button>
      </div>
    );
  }

  const heading = 'text-[11px] font-bold text-fg-muted uppercase tracking-wider px-1 mb-2';
  return (
    <div className="p-4 space-y-4 max-w-2xl mx-auto">
      <div className="relative">
        <Search className="w-4 h-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Lọc theo tên hoặc @username"
          aria-label="Lọc bạn bè"
          className="w-full pl-9 pr-4 py-2.5 bg-surface border border-line rounded-xl text-xs text-fg placeholder:text-fg-muted focus:outline-hidden focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
        />
      </div>
      {all.length === 0 ? (
        <p className="text-center py-8 text-xs text-fg-muted">Không có bạn bè nào khớp</p>
      ) : (
        <>
          {online.length > 0 && (
            <section aria-label="Đang hoạt động">
              <h3 className={heading}>Đang hoạt động ({online.length})</h3>
              <ul className="space-y-1.5">{online.map((f) => row(f, 'online'))}</ul>
            </section>
          )}
          <section aria-label="Tất cả bạn bè">
            <h3 className={heading}>Tất cả bạn bè ({all.length})</h3>
            <ul className="space-y-1.5">{all.map((f) => row(f, 'all'))}</ul>
          </section>
        </>
      )}
    </div>
  );
};
