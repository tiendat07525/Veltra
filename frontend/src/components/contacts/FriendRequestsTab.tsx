'use client';

import React from 'react';
import { Check, X } from 'lucide-react';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { FriendRequest } from '@/types/friend';
import { UserBasicInfo } from '@/types/user';
import { InlineError } from '@/components/ui/InlineError';
import { formatAgo } from '@/lib/last-seen';
import { useNow } from '@/hooks/use-now';
import { useOpenProfile } from '@/components/profile/UserProfileContext';

interface FriendRequestsTabProps {
  receivedRequests: FriendRequest[];
  sentRequests: FriendRequest[];
  actionLoading: boolean;
  onAcceptRequest: (requestId: string) => void;
  onDeclineRequest: (requestId: string) => void;
  // "Thu hồi" a request I sent
  onCancelRequest: (requestId: string) => void;
  // Action errors by request id (ContactsView)
  rowErrors: Record<string, string>;
  onDismissError: (id: string) => void;
}

// Received less than a day ago: highlighted
const RECENT_MS = 24 * 60 * 60 * 1000;

const userOf = (value: FriendRequest['from']): UserBasicInfo | null => (value && typeof value === 'object' ? value : null);
const nameOf = (user: UserBasicInfo | null) => user?.displayName || user?.username || 'Người dùng';

const heading = 'text-[11px] font-bold text-fg-muted uppercase tracking-wider px-1 mb-2';
const smallBtn =
  'flex items-center justify-center gap-1 min-h-9 px-3 rounded-lg text-[11px] font-semibold disabled:opacity-50 transition-colors';

// Avatar + name: opens the profile card of the other user
const Who: React.FC<{ user: UserBasicInfo | null; children?: React.ReactNode }> = ({ user, children }) => {
  const openProfile = useOpenProfile();
  return (
    <button
      type="button"
      onClick={() => user && openProfile(user._id)}
      disabled={!user}
      aria-label={`Xem thông tin ${nameOf(user)}`}
      className="flex-1 min-w-0 flex items-start gap-3 text-left rounded-lg"
    >
      <UserAvatar src={user?.avatarUrl} name={nameOf(user)} size="md" />
      <span className="min-w-0 pt-0.5">
        <span className="block text-sm text-fg truncate">
          <span className="font-semibold">{nameOf(user)}</span>
          {user?.username && <span className="ml-1.5 text-xs text-fg-muted">@{user.username}</span>}
        </span>
        {children}
      </span>
    </button>
  );
};

// When a request was made: "10 phút trước"; sent ones "gửi 10 phút trước" / "vừa gửi"
const when = (request: FriendRequest, now: number, sent: boolean) => {
  const ago = formatAgo(request.createdAt, now);
  if (!ago || !sent) return ago;
  return ago === 'Vừa xong' ? 'vừa gửi' : `gửi ${ago}`;
};

// "3 bạn chung · 10 phút trước"
const meta = (request: FriendRequest, now: number, sent = false) =>
  [request.mutualFriendCount ? `${request.mutualFriendCount} bạn chung` : null, when(request, now, sent)]
    .filter(Boolean)
    .join(' · ');

// Received requests (accept / decline) and sent requests (pending, "Thu hồi")
export const FriendRequestsTab: React.FC<FriendRequestsTabProps> = ({
  receivedRequests,
  sentRequests,
  actionLoading,
  onAcceptRequest,
  onDeclineRequest,
  onCancelRequest,
  rowErrors,
  onDismissError,
}) => {
  const now = useNow();
  return (
    <div className="p-4 space-y-5 max-w-2xl mx-auto">
      <section aria-label="Lời mời nhận được">
        <h3 className={heading}>Lời mời nhận được ({receivedRequests.length})</h3>
        {receivedRequests.length === 0 ? (
          <p className="text-xs text-fg-muted px-1">Không có lời mời nào</p>
        ) : (
          <ul className="space-y-1.5">
            {receivedRequests.map((req) => {
              const sender = userOf(req.from);
              const recent = !!req.createdAt && now - Date.parse(req.createdAt) < RECENT_MS;
              const info = meta(req, now);
              return (
                <li key={req._id}>
                  <div
                    className={`p-3 rounded-xl border ${recent ? 'bg-accent-soft/40 border-primary/30' : 'bg-surface border-line'}`}
                  >
                    <Who user={sender}>
                      {info && <span className="block text-xs text-fg-muted">{info}</span>}
                    </Who>
                    {req.message && (
                      <p className="mt-2 ml-[52px] px-3 py-2 rounded-lg bg-surface-2 text-xs text-fg break-words">
                        {req.message}
                      </p>
                    )}
                    <div className="mt-2 ml-[52px] flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onAcceptRequest(req._id)}
                        disabled={actionLoading}
                        aria-label={`Chấp nhận lời mời của ${nameOf(sender)}`}
                        className={`${smallBtn} bg-primary hover:bg-primary-hover text-on-primary`}
                      >
                        <Check className="w-3.5 h-3.5" aria-hidden="true" /> Chấp nhận
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeclineRequest(req._id)}
                        disabled={actionLoading}
                        aria-label={`Từ chối lời mời của ${nameOf(sender)}`}
                        className={`${smallBtn} bg-surface-2 hover:bg-line text-fg`}
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" /> Từ chối
                      </button>
                    </div>
                  </div>
                  <InlineError message={rowErrors[req._id]} onDismiss={() => onDismissError(req._id)} className="mt-1" />
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Lời mời đã gửi">
        <h3 className={heading}>Lời mời đã gửi ({sentRequests.length})</h3>
        {sentRequests.length === 0 ? (
          <p className="text-xs text-fg-muted px-1">Không có lời mời nào</p>
        ) : (
          <ul className="space-y-1.5">
            {sentRequests.map((req) => {
              const receiver = userOf(req.to);
              const info = meta(req, now, true);
              return (
                <li key={req._id}>
                  <div className="flex items-center gap-2 p-3 rounded-xl bg-surface border border-line">
                    <Who user={receiver}>
                      {info && <span className="block text-xs text-fg-muted">{info}</span>}
                    </Who>
                    <button
                      type="button"
                      onClick={() => onCancelRequest(req._id)}
                      disabled={actionLoading}
                      aria-label={`Thu hồi lời mời gửi ${nameOf(receiver)}`}
                      className={`${smallBtn} shrink-0 bg-surface-2 hover:bg-line text-fg`}
                    >
                      Thu hồi
                    </button>
                  </div>
                  <InlineError message={rowErrors[req._id]} onDismiss={() => onDismissError(req._id)} className="mt-1" />
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
};
