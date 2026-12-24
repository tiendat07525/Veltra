'use client';

import React, { useEffect, useState } from 'react';
import { ArrowLeft, Bell, BellOff, Pin, Search, UserPlus, Video, X } from 'lucide-react';
import { Conversation, ConversationParticipant, PinnedMessage } from '@/types/conversation';
import { UserAvatar } from '@/components/ui/UserAvatar';
import { InlineError } from '@/components/ui/InlineError';
import { formatLastSeen, newestTime } from '@/lib/last-seen';
import { useNow } from '@/hooks/use-now';
import { useConversationFiles } from '@/hooks/use-conversation-files';
import { useOpenProfile } from '@/components/profile/UserProfileContext';
import type { AttachmentGroup, ConversationFile } from '@/types/conversation';
import { GroupActions, GroupInfoPanel } from './GroupInfoPanel';
import { InfoSection } from './InfoSection';
import { FilesAllView, FilesPreview, GROUP_TITLE } from './ConversationFiles';

export type InfoPanelLayout = 'docked' | 'overlay';

interface ConversationInfoPanelProps {
  conversation: Conversation;
  conversationName: string;
  partner: ConversationParticipant | null;
  currentUserId: string;
  onlineIds?: Set<string>;
  lastSeenById?: Record<string, string>;
  // docked: a column next to the chat (wide screens); overlay: a sheet over it (full width on phones)
  layout: InfoPanelLayout;
  onClose: () => void;
  isMuted?: boolean;
  onToggleMute?: () => void;
  // Opens "Tìm trong cuộc trò chuyện"
  onOpenSearch?: () => void;
  // Direct conversations: "Gọi video"
  onStartVideoCall?: () => void;
  callDisabled?: boolean;
  nameOf: (userId: string) => string;
  onJumpToPin?: (pin: PinnedMessage) => void;
  // Rejects with an Error shown under the pin list
  onUnpin?: (messageId: string) => Promise<void>;
  // Groups only
  groupActions?: GroupActions;
  // Raised to open the friend picker ("Thêm thành viên")
  addRequest?: number;
  onRequestAdd?: () => void;
  // Ảnh/Video and File: images open the viewer, videos jump to their message
  onOpenImage: (url: string, name: string) => void;
  onJumpToMessage: (messageId: string, seq: number) => void;
}

const QuickAction: React.FC<{
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}> = ({ icon, label, onClick, active = false, disabled = false }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    aria-pressed={active || undefined}
    className="w-[72px] flex flex-col items-center gap-1.5 text-center disabled:opacity-40 group"
  >
    <span
      className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
        active ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-fg group-hover:text-accent group-hover:bg-accent-soft'
      }`}
      aria-hidden="true"
    >
      {icon}
    </span>
    <span className="text-[11px] leading-tight text-fg-muted">{label}</span>
  </button>
);

// Pins of the conversation, newest first: click = jump to the message, "Bỏ ghim" each
const PinList: React.FC<{
  pins: PinnedMessage[];
  nameOf: (userId: string) => string;
  onJump?: (pin: PinnedMessage) => void;
  onUnpin?: (messageId: string) => Promise<void>;
}> = ({ pins, nameOf, onJump, onUnpin }) => {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (pins.length === 0) {
    return <p className="text-xs text-fg-muted">Chưa có tin nhắn nào được ghim.</p>;
  }

  const unpin = async (messageId: string) => {
    if (!onUnpin) return;
    setBusy(messageId);
    setError(null);
    try {
      await onUnpin(messageId);
    } catch (err: unknown) {
      setError(err instanceof Error && err.message ? err.message : 'Không thể bỏ ghim');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <ul aria-label="Tin nhắn đã ghim" className="space-y-1 -mx-2">
        {[...pins].reverse().map((pin) => (
          <li key={pin.messageId} className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onJump?.(pin)}
              className="min-w-0 flex-1 flex items-start gap-2 text-left rounded-lg px-2 py-1.5 hover:bg-surface-2 transition-colors"
            >
              <Pin className="w-3.5 h-3.5 mt-0.5 shrink-0 text-accent" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-[11px] font-semibold text-fg-muted truncate">{nameOf(pin.senderId)}</span>
                <span className="block text-xs text-fg truncate">{pin.preview}</span>
              </span>
            </button>
            {onUnpin && (
              <button
                type="button"
                onClick={() => void unpin(pin.messageId)}
                disabled={busy !== null}
                className="shrink-0 px-2 py-1 rounded-lg text-[11px] font-semibold text-fg-muted hover:text-danger hover:bg-danger-soft transition-colors disabled:opacity-50"
              >
                Bỏ ghim
              </button>
            )}
          </li>
        ))}
      </ul>
      <InlineError message={error} onDismiss={() => setError(null)} className="mt-2" />
    </>
  );
};

/**
 * "Thông tin hội thoại" / "Thông tin nhóm": opened by the panel button of the chat header.
 * Quick actions (mute, search, add members / video call), pinned messages, members (groups),
 * images / videos and files (newest first, "Xem tất cả" pages through all), "Rời nhóm" (groups).
 * Keyed by conversation id by the caller: its state (lists, open view) belongs to one conversation.
 */
export const ConversationInfoPanel: React.FC<ConversationInfoPanelProps> = ({
  conversation,
  conversationName,
  partner,
  currentUserId,
  onlineIds,
  lastSeenById,
  layout,
  onClose,
  isMuted = false,
  onToggleMute,
  onOpenSearch,
  onStartVideoCall,
  callDisabled = false,
  nameOf,
  onJumpToPin,
  onUnpin,
  groupActions,
  addRequest = 0,
  onRequestAdd,
  onOpenImage,
  onJumpToMessage,
}) => {
  const now = useNow();
  const openProfile = useOpenProfile();
  const isGroup = conversation.type === 'group';
  const isOwner = isGroup && conversation.group?.createdBy === currentUserId;
  const title = isGroup ? 'Thông tin nhóm' : 'Thông tin hội thoại';
  const pins = conversation.pins ?? [];
  const media = useConversationFiles(conversation._id, 'media');
  const files = useConversationFiles(conversation._id, 'file');
  // "Xem tất cả" of one list replaces the body until "Quay lại"
  const [view, setView] = useState<'main' | AttachmentGroup>('main');
  const jumpToFile = (item: ConversationFile) => onJumpToMessage(item.messageId, item.seq);

  // Overlay: Escape closes it
  useEffect(() => {
    if (layout !== 'overlay') return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [layout, onClose]);

  const quickActions = (
    <div className="flex justify-center gap-1 px-4 pb-4">
      {onToggleMute && (
        <QuickAction
          icon={isMuted ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
          label={isMuted ? 'Bật thông báo' : 'Tắt thông báo'}
          onClick={onToggleMute}
          active={isMuted}
        />
      )}
      {onOpenSearch && (
        <QuickAction icon={<Search className="w-4 h-4" />} label="Tìm tin nhắn" onClick={onOpenSearch} />
      )}
      {isGroup && isOwner && onRequestAdd && (
        <QuickAction icon={<UserPlus className="w-4 h-4" />} label="Thêm thành viên" onClick={onRequestAdd} />
      )}
      {!isGroup && onStartVideoCall && (
        <QuickAction
          icon={<Video className="w-4 h-4" />}
          label="Gọi video"
          onClick={onStartVideoCall}
          disabled={callDisabled}
        />
      )}
    </div>
  );

  const pinSection = (
    <InfoSection title={pins.length ? `Tin nhắn đã ghim (${pins.length})` : 'Tin nhắn đã ghim'}>
      <PinList pins={pins} nameOf={nameOf} onJump={onJumpToPin} onUnpin={onUnpin} />
    </InfoSection>
  );

  const fileSections = (
    <>
      {(['media', 'file'] as const).map((group) => (
        <InfoSection key={group} title={GROUP_TITLE[group]}>
          <FilesPreview
            group={group}
            files={group === 'media' ? media : files}
            onOpenImage={onOpenImage}
            onJump={jumpToFile}
            onShowAll={() => setView(group)}
          />
        </InfoSection>
      ))}
    </>
  );

  const partnerOnline = !!partner && !!onlineIds?.has(partner._id);
  const status = partner
    ? partnerOnline
      ? 'Đang hoạt động'
      : formatLastSeen(newestTime(lastSeenById?.[partner._id], partner.lastSeenAt), now) || 'Ngoại tuyến'
    : null;

  const body = isGroup && groupActions ? (
    <GroupInfoPanel
      conversation={conversation}
      currentUserId={currentUserId}
      onlineIds={onlineIds}
      addRequest={addRequest}
      before={
        <>
          {quickActions}
          {pinSection}
        </>
      }
      after={fileSections}
      {...groupActions}
    />
  ) : (
    <div className="flex-1 overflow-y-auto">
      <section className="flex flex-col items-center text-center gap-1.5 px-4 pt-5 pb-3">
        <UserAvatar
          src={partner?.avatarUrl}
          name={conversationName}
          size="lg"
          status={partnerOnline ? 'online' : 'offline'}
          showStatus={partnerOnline}
        />
        <p className="text-base font-bold text-fg break-words">{conversationName}</p>
        {status && <p className="text-[11px] text-fg-muted">{status}</p>}
        {partner && (
          <button
            type="button"
            onClick={() => openProfile(partner._id)}
            className="mt-1 min-h-8 px-3 rounded-xl bg-surface-2 hover:bg-line text-[11px] font-semibold text-fg"
          >
            Xem thông tin tài khoản
          </button>
        )}
      </section>
      {quickActions}
      {pinSection}
      {fileSections}
    </div>
  );

  const panel = (
    <aside
      className={
        layout === 'docked'
          ? 'w-[340px] shrink-0 h-full flex flex-col bg-surface border-l border-line'
          : 'w-full md:max-w-sm h-full flex flex-col bg-surface border-l border-line shadow-2xl'
      }
      onClick={(e) => e.stopPropagation()}
      role={layout === 'overlay' ? 'dialog' : 'complementary'}
      aria-modal={layout === 'overlay' ? true : undefined}
      aria-label={title}
    >
      <div className="h-16 px-2 flex items-center gap-1 border-b border-line shrink-0">
        {layout === 'overlay' && (
          <button
            type="button"
            onClick={onClose}
            className="md:hidden p-2.5 rounded-xl text-fg-muted hover:text-fg hover:bg-surface-2"
            aria-label="Quay lại cuộc trò chuyện"
          >
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
          </button>
        )}
        <h3 className="flex-1 min-w-0 px-2 text-sm font-bold text-fg truncate">{title}</h3>
        <button
          type="button"
          onClick={onClose}
          className={`p-2.5 rounded-xl text-fg-muted hover:text-fg hover:bg-surface-2 ${
            layout === 'overlay' ? 'hidden md:inline-flex' : ''
          }`}
          aria-label="Đóng"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </button>
      </div>
      {view === 'main' ? (
        body
      ) : (
        <FilesAllView
          group={view}
          files={view === 'media' ? media : files}
          onOpenImage={onOpenImage}
          onJump={jumpToFile}
          onBack={() => setView('main')}
        />
      )}
    </aside>
  );

  if (layout === 'docked') return panel;
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/50 backdrop-blur-xs" onClick={onClose}>
      {panel}
    </div>
  );
};
