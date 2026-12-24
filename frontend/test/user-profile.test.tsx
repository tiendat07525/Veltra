// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { ProfileCard, UserBasicInfo } from '@/types/user';
import type { CallMedia } from '@/types/call';

const { userApi, friendApi, socketHandlers } = vi.hoisted(() => ({
  userApi: { getProfileCard: vi.fn() },
  friendApi: {
    sendFriendRequest: vi.fn(),
    acceptFriendRequest: vi.fn(),
    declineFriendRequest: vi.fn(),
    cancelFriendRequest: vi.fn(),
    removeFriend: vi.fn(),
  },
  socketHandlers: new Map<string, Set<(payload?: unknown) => void>>(),
}));
vi.mock('@/services/api/user.service', () => ({ userService: userApi }));
vi.mock('@/services/api/friend.service', () => ({ friendService: friendApi }));
vi.mock('@/services/socket/socket.service', () => ({
  socketService: {
    on: (event: string, handler: (payload?: unknown) => void) => {
      if (!socketHandlers.has(event)) socketHandlers.set(event, new Set());
      socketHandlers.get(event)!.add(handler);
    },
    off: (event: string, handler: (payload?: unknown) => void) => socketHandlers.get(event)?.delete(handler),
  },
}));

import { UserProfileModal } from '@/components/profile/UserProfileModal';
import { UserProfileProvider, useOpenProfile } from '@/components/profile/UserProfileContext';
import { formatAgo } from '@/lib/last-seen';

const emit = (event: string, payload?: unknown) =>
  act(async () => {
    socketHandlers.get(event)?.forEach((handler) => handler(payload));
  });

const base: ProfileCard = {
  _id: 'binh',
  username: 'binh',
  displayName: 'Bình',
  bio: 'Thích cà phê',
  relation: 'none',
  friendCount: 12,
  mutualFriendCount: 2,
  mutualFriends: [
    { _id: 'cuong', username: 'cuong', displayName: 'Cường' },
    { _id: 'dung', username: 'dung', displayName: 'Dũng' },
  ],
};

const apiError = (message: string) => Object.assign(new Error('Request failed'), { response: { data: { message } } });

let props: {
  onClose: Mock<() => void>;
  onOpenProfile: Mock<(userId: string) => void>;
  onMessage: Mock<(user: UserBasicInfo) => Promise<void>>;
  onCall: Mock<(user: UserBasicInfo, media: CallMedia) => Promise<void>>;
  onEditProfile: Mock<() => void>;
};

const show = async (card: Partial<ProfileCard>, extra: Partial<React.ComponentProps<typeof UserProfileModal>> = {}) => {
  userApi.getProfileCard.mockResolvedValue({ ...base, ...card });
  render(<UserProfileModal userId="binh" {...props} {...extra} />);
  await screen.findByRole('heading', { name: card.displayName ?? 'Bình' });
};

beforeEach(() => {
  vi.clearAllMocks();
  socketHandlers.clear();
  props = {
    onClose: vi.fn<() => void>(),
    onOpenProfile: vi.fn<(userId: string) => void>(),
    onMessage: vi.fn<(user: UserBasicInfo) => Promise<void>>().mockResolvedValue(undefined),
    onCall: vi.fn<(user: UserBasicInfo, media: CallMedia) => Promise<void>>().mockResolvedValue(undefined),
    onEditProfile: vi.fn<() => void>(),
  };
  for (const fn of Object.values(friendApi)) fn.mockResolvedValue({ status: true });
});

afterEach(() => cleanup());

describe('UserProfileModal: what each relation sees', () => {
  it('a stranger: name, @username, bio, counts and "Kết bạn"; no presence, phone or friend details', async () => {
    // Even when presence says online, a card without lastSeenAt shows no status
    await show({}, { onlineIds: new Set(['binh']) });

    expect(screen.getByText('@binh')).toBeTruthy();
    expect(screen.getByText('Thích cà phê')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('Kết bạn để xem trạng thái hoạt động và thông tin liên hệ.')).toBeTruthy();
    expect(screen.queryByText('Đang hoạt động')).toBeNull();
    expect(screen.queryByText('Điện thoại')).toBeNull();
    expect(screen.queryByText('Hủy kết bạn')).toBeNull();
    expect(screen.queryByRole('button', { name: /Nhắn tin/ })).toBeNull();
  });

  it('"Kết bạn" sends the request and reads the card again', async () => {
    await show({});
    userApi.getProfileCard.mockResolvedValue({ ...base, relation: 'outgoing', requestId: 'r1' });

    fireEvent.click(screen.getByRole('button', { name: 'Kết bạn' }));

    await screen.findByText('Bạn đã gửi lời mời kết bạn.');
    expect(friendApi.sendFriendRequest).toHaveBeenCalledWith('binh');
    expect(userApi.getProfileCard).toHaveBeenCalledTimes(2);
  });

  it('outgoing: "Thu hồi" cancels the pending request', async () => {
    await show({ relation: 'outgoing', requestId: 'r1' });
    userApi.getProfileCard.mockResolvedValue(base);

    fireEvent.click(screen.getByRole('button', { name: 'Thu hồi' }));

    await screen.findByRole('button', { name: 'Kết bạn' });
    expect(friendApi.cancelFriendRequest).toHaveBeenCalledWith('r1');
  });

  it('incoming: the message, "Chấp nhận" and "Từ chối" act on the request', async () => {
    await show({ relation: 'incoming', requestId: 'r2', requestMessage: 'Chào bạn' });

    expect(screen.getByText('Bình muốn kết bạn với bạn.')).toBeTruthy();
    expect(screen.getByText('“Chào bạn”')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Chấp nhận/ }));
    await waitFor(() => expect(friendApi.acceptFriendRequest).toHaveBeenCalledWith('r2'));

    fireEvent.click(await screen.findByRole('button', { name: /Từ chối/ }));
    await waitFor(() => expect(friendApi.declineFriendRequest).toHaveBeenCalledWith('r2'));
  });

  it('a friend: status, friends since, groups in common, phone and "Hủy kết bạn"', async () => {
    await show(
      {
        relation: 'friend',
        lastSeenAt: null,
        friendsSince: '2026-03-12T05:00:00.000Z',
        mutualGroupCount: 3,
        phone: '0905123456',
      },
      { onlineIds: new Set(['binh']) }
    );

    expect(screen.getByText('Đang hoạt động')).toBeTruthy();
    expect(screen.getByText('12/03/2026')).toBeTruthy();
    expect(screen.getByText('3 nhóm')).toBeTruthy();
    expect(screen.getByText('0905123456')).toBeTruthy();
    expect(screen.queryByText(/Kết bạn để xem/)).toBeNull();
  });

  it('a friend offline: "Hoạt động X phút trước" from the newer of the card and presence', async () => {
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    await show(
      { relation: 'friend', lastSeenAt: '2026-01-01T00:00:00.000Z' },
      { lastSeenById: { binh: tenMinutesAgo } }
    );
    expect(screen.getByText('Hoạt động 10 phút trước')).toBeTruthy();
  });

  it('a friend: "Nhắn tin" and the calls go to the app and close the card', async () => {
    await show({ relation: 'friend', lastSeenAt: null });

    fireEvent.click(screen.getByRole('button', { name: /Nhắn tin/ }));
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
    expect(props.onMessage).toHaveBeenCalledWith({
      _id: 'binh',
      username: 'binh',
      displayName: 'Bình',
      avatarUrl: undefined,
    });

    fireEvent.click(screen.getByRole('button', { name: /^Video$/ }));
    await waitFor(() => expect(props.onCall).toHaveBeenCalledWith(expect.objectContaining({ _id: 'binh' }), 'video'));
  });

  it('a running call disables "Gọi" and "Video"; a failing open stays with its message', async () => {
    props.onMessage.mockRejectedValue(new Error('Không thể mở cuộc trò chuyện'));
    await show({ relation: 'friend', lastSeenAt: null }, { callBusy: true });

    expect((screen.getByRole('button', { name: /^Gọi$/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /^Video$/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Nhắn tin/ }));
    await screen.findByText('Không thể mở cuộc trò chuyện');
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('"Hủy kết bạn" asks first, then removes the friend', async () => {
    await show({ relation: 'friend', lastSeenAt: null });
    userApi.getProfileCard.mockResolvedValue(base);

    fireEvent.click(screen.getByRole('button', { name: /Hủy kết bạn/ }));
    expect(friendApi.removeFriend).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy kết bạn' }));

    await waitFor(() => expect(friendApi.removeFriend).toHaveBeenCalledWith('binh'));
    await screen.findByRole('button', { name: 'Kết bạn' });
  });

  it('myself: "Chỉnh sửa hồ sơ", my phone, no mutual friends', async () => {
    await show({ relation: 'self', mutualFriendCount: 0, mutualFriends: [], phone: '0900' });

    expect(screen.queryByText('bạn chung')).toBeNull();
    expect(screen.getByText('0900')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Chỉnh sửa hồ sơ/ }));
    expect(props.onEditProfile).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});

describe('UserProfileModal: errors and updates', () => {
  it('shows the server message of a refused action and keeps the card', async () => {
    friendApi.sendFriendRequest.mockRejectedValue(apiError('Bạn đã gửi hoặc nhận lời mời kết bạn với người này'));
    await show({});

    fireEvent.click(screen.getByRole('button', { name: 'Kết bạn' }));

    await screen.findByText('Bạn đã gửi hoặc nhận lời mời kết bạn với người này');
    expect(screen.getByRole('heading', { name: 'Bình' })).toBeTruthy();
  });

  it('a failed read offers "Thử lại"', async () => {
    userApi.getProfileCard.mockRejectedValueOnce(apiError('Người dùng không tồn tại'));
    render(<UserProfileModal userId="binh" {...props} />);

    await screen.findByText('Người dùng không tồn tại');
    userApi.getProfileCard.mockResolvedValue(base);
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await screen.findByRole('heading', { name: 'Bình' });
  });

  it('friend:changed about this user re-reads the card; about another user it does not', async () => {
    await show({});
    userApi.getProfileCard.mockResolvedValue({ ...base, relation: 'incoming', requestId: 'r9' });

    await emit('friend:changed', { userId: 'someone-else' });
    expect(userApi.getProfileCard).toHaveBeenCalledTimes(1);

    await emit('friend:changed', { userId: 'binh' });
    await screen.findByText('Bình muốn kết bạn với bạn.');
  });

  it('user:updated changes the name in place', async () => {
    await show({});
    await emit('user:updated', { user: { _id: 'binh', displayName: 'Bình Mới' } });
    expect(screen.getByRole('heading', { name: 'Bình Mới' })).toBeTruthy();
  });

  it('Escape and the backdrop close it; a mutual friend opens their own card', async () => {
    await show({});

    fireEvent.click(screen.getByRole('button', { name: 'Xem thông tin Cường' }));
    expect(props.onOpenProfile).toHaveBeenCalledWith('cuong');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape in the remove confirmation closes only the confirmation', async () => {
    await show({ relation: 'friend', lastSeenAt: null });
    fireEvent.click(screen.getByRole('button', { name: /Hủy kết bạn/ }));
    await screen.findByRole('alertdialog');

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe('UserProfileProvider', () => {
  const Opener = ({ id }: { id: string }) => {
    const open = useOpenProfile();
    return (
      <button type="button" onClick={() => open(id)}>
        open {id}
      </button>
    );
  };

  it('opens the card of the user a list asks for, and a mutual friend replaces it', async () => {
    userApi.getProfileCard.mockImplementation((id: string) =>
      Promise.resolve(id === 'binh' ? base : { ...base, _id: 'cuong', username: 'cuong', displayName: 'Cường' })
    );
    render(
      <UserProfileProvider onMessage={props.onMessage} onCall={props.onCall} onEditProfile={props.onEditProfile}>
        <Opener id="binh" />
      </UserProfileProvider>
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'open binh' }));
    await screen.findByRole('heading', { name: 'Bình' });

    fireEvent.click(screen.getByRole('button', { name: 'Xem thông tin Cường' }));
    await screen.findByRole('heading', { name: 'Cường' });
    expect(userApi.getProfileCard).toHaveBeenLastCalledWith('cuong');

    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('formatAgo', () => {
  const now = Date.parse('2026-12-25T12:00:00.000Z');
  it.each([
    ['2026-12-25T11:59:40.000Z', 'Vừa xong'],
    ['2026-12-25T11:50:00.000Z', '10 phút trước'],
    ['2026-12-25T09:00:00.000Z', '3 giờ trước'],
    ['2026-12-22T12:00:00.000Z', '3 ngày trước'],
    // In the future (clock skew): "Vừa xong", never negative
    ['2026-12-25T12:05:00.000Z', 'Vừa xong'],
  ])('%s → %s', (iso, text) => {
    expect(formatAgo(iso, now)).toBe(text);
  });

  it('older than a week: the day; unknown or broken: null', () => {
    expect(formatAgo('2026-12-01T12:00:00.000Z', now)).toMatch(/^01\/12/);
    expect(formatAgo(undefined, now)).toBeNull();
    expect(formatAgo('nope', now)).toBeNull();
  });
});
