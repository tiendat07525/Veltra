'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Loader2,
  MessageCircle,
  Pencil,
  Phone,
  UserMinus,
  UserPlus,
  Users,
  Video,
  X,
  HeartHandshake,
} from 'lucide-react';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { InlineError } from '@/components/ui/InlineError';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useUserProfile } from '@/hooks/use-user-profile';
import { useNow } from '@/hooks/use-now';
import { formatLastSeen, newestTime } from '@/lib/last-seen';
import type { ProfileCard, UserBasicInfo } from '@/types/user';
import type { CallMedia } from '@/types/call';

export interface UserProfileModalProps {
  userId: string;
  onClose: () => void;
  // Opens another user's card (a mutual friend)
  onOpenProfile: (userId: string) => void;
  // Presence (usePresence): online dot / "Hoạt động X phút trước" when the server allows it
  onlineIds?: Set<string>;
  lastSeenById?: Record<string, string>;
  // Reject with an Error whose message is shown in the card
  onMessage: (user: UserBasicInfo) => Promise<void>;
  onCall: (user: UserBasicInfo, media: CallMedia) => Promise<void>;
  // A call is already running (one call per user)
  callBusy?: boolean;
  onEditProfile: () => void;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
// "12/03/2026" in local time
const fullDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
};

const nameOf = (user: { displayName?: string; username?: string }) => user.displayName || user.username || 'Người dùng';

const btn = 'min-h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50';
const primaryBtn = `${btn} bg-primary hover:bg-primary-hover text-on-primary`;
const secondaryBtn = `${btn} bg-surface-2 hover:bg-line text-fg`;

const DetailRow: React.FC<{ icon: React.ReactNode; label: string; value: React.ReactNode }> = ({ icon, label, value }) => (
  <div className="flex items-center gap-3 py-2 text-xs">
    <span className="text-fg-muted shrink-0" aria-hidden="true">
      {icon}
    </span>
    <span className="flex-1 text-fg-muted">{label}</span>
    <span className="text-fg font-medium text-right break-all">{value}</span>
  </div>
);

/**
 * "Thông tin tài khoản": opened from the friend list, requests, search, group members and the
 * direct chat panel (UserProfileProvider). What is shown and which buttons depend on the
 * relation the server reports; every change re-reads the card.
 */
export const UserProfileModal: React.FC<UserProfileModalProps> = ({
  userId,
  onClose,
  onOpenProfile,
  onlineIds,
  lastSeenById,
  onMessage,
  onCall,
  callBusy = false,
  onEditProfile,
}) => {
  const profile = useUserProfile(userId);
  const now = useNow();
  const [confirmRemove, setConfirmRemove] = useState(false);
  // Errors of "Nhắn tin" / "Gọi" (the app's handlers)
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  // Escape closes the card, not while the remove confirmation is open (it closes itself)
  useEffect(() => {
    if (confirmRemove) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmRemove, onClose]);

  const card = profile.card;
  const basic = (c: ProfileCard): UserBasicInfo => ({
    _id: c._id,
    username: c.username,
    displayName: c.displayName,
    avatarUrl: c.avatarUrl,
  });

  const runOpen = async (action: () => Promise<void>) => {
    setOpening(true);
    setOpenError(null);
    try {
      await action();
      onClose();
    } catch (err: unknown) {
      setOpenError(err instanceof Error && err.message ? err.message : 'Thao tác thất bại, thử lại sau');
    } finally {
      setOpening(false);
    }
  };

  // Presence only when the server sent lastSeenAt (friends + co-members)
  const showsPresence = !!card && card.relation !== 'self' && card.lastSeenAt !== undefined;
  const online = showsPresence && !!onlineIds?.has(userId);
  const status = !showsPresence
    ? null
    : online
      ? 'Đang hoạt động'
      : formatLastSeen(newestTime(lastSeenById?.[userId], card?.lastSeenAt), now) || 'Ngoại tuyến';

  const busy = profile.busy !== null || opening;

  const notice = (() => {
    if (!card) return null;
    if (card.relation === 'none')
      return <p className="text-fg-muted">Kết bạn để xem trạng thái hoạt động và thông tin liên hệ.</p>;
    if (card.relation === 'outgoing') return <p className="text-fg-muted">Bạn đã gửi lời mời kết bạn.</p>;
    if (card.relation === 'incoming')
      return (
        <>
          <p className="text-accent font-semibold">{nameOf(card)} muốn kết bạn với bạn.</p>
          {card.requestMessage && <p className="mt-1 text-fg break-words">&ldquo;{card.requestMessage}&rdquo;</p>}
        </>
      );
    return null;
  })();

  const actions = (() => {
    if (!card) return null;
    switch (card.relation) {
      case 'self':
        return (
          <button
            type="button"
            className={secondaryBtn}
            onClick={() => {
              onEditProfile();
              onClose();
            }}
          >
            <Pencil className="w-3.5 h-3.5" aria-hidden="true" /> Chỉnh sửa hồ sơ
          </button>
        );
      case 'none':
        return (
          <button type="button" className={primaryBtn} disabled={busy} onClick={() => void profile.sendRequest()}>
            {profile.busy === 'send' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            Kết bạn
          </button>
        );
      case 'outgoing':
        return (
          <>
            <span className="inline-flex items-center gap-1.5 text-xs text-fg-muted font-medium px-2">
              <Clock className="w-3.5 h-3.5" aria-hidden="true" /> Đã gửi lời mời
            </span>
            <button type="button" className={secondaryBtn} disabled={busy} onClick={() => void profile.cancel()}>
              {profile.busy === 'cancel' && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              Thu hồi
            </button>
          </>
        );
      case 'incoming':
        return (
          <>
            <button type="button" className={primaryBtn} disabled={busy} onClick={() => void profile.accept()}>
              <Check className="w-3.5 h-3.5" aria-hidden="true" /> Chấp nhận
            </button>
            <button type="button" className={secondaryBtn} disabled={busy} onClick={() => void profile.decline()}>
              <X className="w-3.5 h-3.5" aria-hidden="true" /> Từ chối
            </button>
          </>
        );
      case 'friend':
        return (
          <>
            <button
              type="button"
              className={primaryBtn}
              disabled={busy}
              onClick={() => void runOpen(() => onMessage(basic(card)))}
            >
              <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" /> Nhắn tin
            </button>
            <button
              type="button"
              className={secondaryBtn}
              disabled={busy || callBusy}
              onClick={() => void runOpen(() => onCall(basic(card), 'audio'))}
            >
              <Phone className="w-3.5 h-3.5" aria-hidden="true" /> Gọi
            </button>
            <button
              type="button"
              className={secondaryBtn}
              disabled={busy || callBusy}
              onClick={() => void runOpen(() => onCall(basic(card), 'video'))}
            >
              <Video className="w-3.5 h-3.5" aria-hidden="true" /> Video
            </button>
          </>
        );
    }
  })();

  const body = (() => {
    if (profile.loading) {
      return (
        <div className="flex justify-center py-16">
          <Loader2 className="w-5 h-5 animate-spin text-primary" aria-label="Đang tải" />
        </div>
      );
    }
    if (!card) {
      return (
        <div className="p-5 space-y-3 text-center">
          <InlineError message={profile.error ?? 'Không thể tải thông tin người dùng'} />
          <button type="button" className={secondaryBtn} onClick={profile.retry}>
            Thử lại
          </button>
        </div>
      );
    }
    return (
      <div className="flex-1 overflow-y-auto">
        <div className="h-16 bg-accent-soft" aria-hidden="true" />
        <section className="flex flex-col items-center text-center -mt-10 px-5 pb-4">
          <div className="rounded-full ring-4 ring-surface">
            <UserAvatar src={card.avatarUrl} name={nameOf(card)} size="xl" status="online" showStatus={online} />
          </div>
          <h2 id="user-profile-title" className="mt-2 text-lg font-bold text-fg break-words">
            {nameOf(card)}
          </h2>
          <p className="text-xs text-fg-muted">@{card.username}</p>
          {status && <p className={`mt-1 text-[11px] ${online ? 'text-online font-semibold' : 'text-fg-muted'}`}>{status}</p>}
          {card.bio && <p className="mt-3 text-xs text-fg leading-5 whitespace-pre-line break-words">{card.bio}</p>}
          <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs">
            <span>
              <b className="font-semibold text-fg">{card.friendCount}</b> <span className="text-fg-muted">bạn bè</span>
            </span>
            {card.relation !== 'self' && (
              <span className="inline-flex items-center gap-1.5">
                {card.mutualFriends.length > 0 && (
                  <span className="flex -space-x-1.5">
                    {card.mutualFriends.map((friend) => (
                      <button
                        key={friend._id}
                        type="button"
                        onClick={() => onOpenProfile(friend._id)}
                        className="rounded-full ring-2 ring-surface"
                        title={nameOf(friend)}
                        aria-label={`Xem thông tin ${nameOf(friend)}`}
                      >
                        <UserAvatar src={friend.avatarUrl} name={nameOf(friend)} size="xxs" />
                      </button>
                    ))}
                  </span>
                )}
                <span>
                  <b className="font-semibold text-fg">{card.mutualFriendCount}</b>{' '}
                  <span className="text-fg-muted">bạn chung</span>
                </span>
              </span>
            )}
          </div>
        </section>

        {notice && (
          <div
            className={`mx-5 mb-3 px-3 py-2.5 rounded-xl text-[11px] text-center ${
              card.relation === 'incoming' ? 'bg-accent-soft' : 'bg-surface-2'
            }`}
          >
            {notice}
          </div>
        )}

        <div className="px-5 pb-3 flex flex-wrap items-center justify-center gap-2">{actions}</div>
        <div className="px-5">
          <InlineError message={profile.actionError ?? openError} onDismiss={() => {
            profile.clearActionError();
            setOpenError(null);
          }} className="mb-3" />
        </div>

        {card.relation === 'friend' && (
          <section className="border-t-[6px] border-surface-2 px-5 py-2" aria-label="Thông tin bạn bè">
            {card.friendsSince && (
              <DetailRow icon={<HeartHandshake className="w-4 h-4" />} label="Bạn bè từ" value={fullDate(card.friendsSince)} />
            )}
            <DetailRow
              icon={<Users className="w-4 h-4" />}
              label="Nhóm chung"
              value={`${card.mutualGroupCount ?? 0} nhóm`}
            />
            {card.phone && <DetailRow icon={<Phone className="w-4 h-4" />} label="Điện thoại" value={card.phone} />}
            <button
              type="button"
              onClick={() => setConfirmRemove(true)}
              disabled={busy}
              className="mt-1 w-full flex items-center gap-3 py-2.5 text-xs font-semibold text-danger border-t border-line disabled:opacity-50"
            >
              <UserMinus className="w-4 h-4" aria-hidden="true" /> Hủy kết bạn
            </button>
          </section>
        )}

        {card.relation === 'self' && (
          <section className="border-t-[6px] border-surface-2 px-5 py-3 space-y-1">
            {card.phone && <DetailRow icon={<Phone className="w-4 h-4" />} label="Điện thoại" value={card.phone} />}
            <p className="text-[11px] text-fg-muted leading-5">
              Mọi người thấy tên, @username, mô tả và số bạn bè của bạn. Bạn bè thấy thêm trạng thái hoạt động và số
              điện thoại.
            </p>
          </section>
        )}
      </div>
    );
  })();

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs sm:p-4"
        onClick={onClose}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={card ? 'user-profile-title' : undefined}
          aria-label={card ? undefined : 'Thông tin tài khoản'}
          onClick={(e) => e.stopPropagation()}
          className="w-full sm:max-w-sm max-h-[92dvh] flex flex-col bg-surface border border-line rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden"
        >
          <div className="h-12 px-2 flex items-center border-b border-line shrink-0">
            <span className="flex-1 px-2 text-sm font-bold text-fg">Thông tin tài khoản</span>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              className="p-2.5 rounded-xl text-fg-muted hover:text-fg hover:bg-surface-2"
              aria-label="Đóng"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
          {body}
        </div>
      </div>
      <ConfirmDialog
        open={confirmRemove}
        title="Hủy kết bạn?"
        description={`${card ? nameOf(card) : 'Người này'} sẽ bị xóa khỏi danh sách bạn bè. Không thể hoàn tác.`}
        confirmLabel="Hủy kết bạn"
        onConfirm={profile.remove}
        onClose={() => setConfirmRemove(false)}
      />
    </>
  );
};
