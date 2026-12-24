// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { CallMedia } from '@/types/call';
import type { FriendRequest } from '@/types/friend';
import type { UserBasicInfo } from '@/types/user';

const { userApi, friendApi, socketHandlers } = vi.hoisted(() => ({
  userApi: { getUsers: vi.fn(), getProfileCard: vi.fn() },
  friendApi: {
    getFriends: vi.fn(),
    getFriendRequests: vi.fn(),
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

import { ContactsView, type ContactsTab } from '@/components/contacts/ContactsView';
import { UserProfileProvider } from '@/components/profile/UserProfileContext';

const emit = (event: string, payload?: unknown) =>
  act(async () => {
    socketHandlers.get(event)?.forEach((handler) => handler(payload));
  });

const user = (id: string, displayName: string): UserBasicInfo => ({ _id: id, username: id, displayName });
const friends = [user('thu', 'Thu Trang'), user('an', 'Ánh'), user('bao', 'Bảo Ngọc'), user('hai', 'Hải Đăng')];

const minutesAgo = (n: number) => new Date(Date.now() - n * 60 * 1000).toISOString();
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
const requests = (): { sent: FriendRequest[]; received: FriendRequest[] } => ({
  received: [
    {
      _id: 'r-in',
      from: user('quoc', 'Quốc Bảo'),
      to: 'me',
      status: 'pending',
      message: 'Bạn cùng lớp nè',
      mutualFriendCount: 3,
      createdAt: minutesAgo(10.5),
    },
  ],
  sent: [
    { _id: 'r-out', from: 'me', to: user('duc', 'Đức Anh'), status: 'pending', mutualFriendCount: 0, createdAt: daysAgo(1.2) },
  ],
});

let onCall: Mock<(user: UserBasicInfo, media: CallMedia) => Promise<void>>;

const renderContacts = async (tab: ContactsTab = 'friends', online: string[] = ['bao', 'hai']) => {
  render(
    <UserProfileProvider onMessage={vi.fn()} onCall={vi.fn()} onEditProfile={vi.fn()}>
      <ContactsView
        currentUserId="me"
        initialTab={tab}
        onStartChat={vi.fn().mockResolvedValue(undefined)}
        onCall={onCall}
        onlineIds={new Set(online)}
      />
    </UserProfileProvider>
  );
  await waitFor(() => expect(friendApi.getFriendRequests).toHaveBeenCalled());
};

const namesIn = (label: string) =>
  within(screen.getByRole('region', { name: label }))
    .getAllByRole('button', { name: /^Xem thông tin / })
    .map((b) => b.getAttribute('aria-label')!.replace('Xem thông tin ', ''));

beforeEach(() => {
  vi.clearAllMocks();
  socketHandlers.clear();
  onCall = vi.fn<(user: UserBasicInfo, media: CallMedia) => Promise<void>>().mockResolvedValue(undefined);
  friendApi.getFriends.mockResolvedValue(friends);
  friendApi.getFriendRequests.mockImplementation(() => Promise.resolve(requests()));
  friendApi.cancelFriendRequest.mockResolvedValue({ status: true });
  friendApi.removeFriend.mockResolvedValue({ status: true });
  userApi.getProfileCard.mockResolvedValue({
    _id: 'bao',
    username: 'bao',
    displayName: 'Bảo Ngọc',
    relation: 'friend',
    friendCount: 4,
    mutualFriendCount: 1,
    mutualFriends: [],
    lastSeenAt: null,
  });
});

afterEach(() => cleanup());

describe('Contacts: Bạn bè', () => {
  it('lists online friends first, then everyone by name (Vietnamese order)', async () => {
    await renderContacts();
    await screen.findByRole('region', { name: 'Tất cả bạn bè' });

    expect(namesIn('Đang hoạt động')).toEqual(['Bảo Ngọc', 'Hải Đăng']);
    expect(namesIn('Tất cả bạn bè')).toEqual(['Ánh', 'Bảo Ngọc', 'Hải Đăng', 'Thu Trang']);
    expect(screen.getByText('Đang hoạt động (2)')).toBeTruthy();
  });

  it('filters by name or @username, ignoring accents', async () => {
    await renderContacts('friends', []);
    const filter = await screen.findByRole('searchbox', { name: 'Lọc bạn bè' });

    fireEvent.change(filter, { target: { value: 'hai dang' } });
    expect(namesIn('Tất cả bạn bè')).toEqual(['Hải Đăng']);

    fireEvent.change(filter, { target: { value: 'thu' } });
    expect(namesIn('Tất cả bạn bè')).toEqual(['Thu Trang']);

    fireEvent.change(filter, { target: { value: 'zzz' } });
    expect(screen.getByText('Không có bạn bè nào khớp')).toBeTruthy();
  });

  it('a row opens the profile card of that friend', async () => {
    await renderContacts('friends', []);
    fireEvent.click(await screen.findByRole('button', { name: 'Xem thông tin Bảo Ngọc' }));

    await screen.findByRole('dialog');
    expect(userApi.getProfileCard).toHaveBeenCalledWith('bao');
  });

  it('⋯: "Gọi video" calls the friend; Escape closes the menu', async () => {
    await renderContacts('friends', []);
    fireEvent.click(await screen.findByRole('button', { name: 'Thêm thao tác với Ánh' }));
    const menu = screen.getByRole('menu', { name: 'Thao tác với Ánh' });

    fireEvent.click(within(menu).getByRole('menuitem', { name: /Gọi video/ }));
    await waitFor(() => expect(onCall).toHaveBeenCalledWith(friends[1], 'video'));
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Thêm thao tác với Ánh' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('⋯: "Hủy kết bạn" asks first, then removes the friend', async () => {
    await renderContacts('friends', []);
    fireEvent.click(await screen.findByRole('button', { name: 'Thêm thao tác với Ánh' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Hủy kết bạn/ }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Hủy kết bạn?')).toBeTruthy();
    expect(friendApi.removeFriend).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy kết bạn' }));

    await waitFor(() => expect(friendApi.removeFriend).toHaveBeenCalledWith('an'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Xem thông tin Ánh' })).toBeNull());
  });

  it('friend:changed reloads the friends and the requests', async () => {
    await renderContacts();
    await screen.findByRole('region', { name: 'Tất cả bạn bè' });
    friendApi.getFriends.mockResolvedValue([...friends, user('moi', 'Mới')]);

    await emit('friend:changed', { userId: 'moi' });

    await screen.findByRole('button', { name: 'Xem thông tin Mới' });
    expect(friendApi.getFriendRequests).toHaveBeenCalledTimes(2);
  });
});

describe('Contacts: Lời mời', () => {
  it('received: mutual friends, when, the message, accept / decline', async () => {
    await renderContacts('requests');
    const received = await screen.findByRole('region', { name: 'Lời mời nhận được' });

    expect(within(received).getByText('3 bạn chung · 10 phút trước')).toBeTruthy();
    expect(within(received).getByText('Bạn cùng lớp nè')).toBeTruthy();
    expect(within(received).getByRole('button', { name: 'Chấp nhận lời mời của Quốc Bảo' })).toBeTruthy();
    expect(within(received).getByRole('button', { name: 'Từ chối lời mời của Quốc Bảo' })).toBeTruthy();
  });

  it('sent: "Thu hồi" cancels the request and the row goes', async () => {
    await renderContacts('requests');
    const sent = await screen.findByRole('region', { name: 'Lời mời đã gửi' });
    expect(within(sent).getByText('gửi 1 ngày trước')).toBeTruthy();

    fireEvent.click(within(sent).getByRole('button', { name: 'Thu hồi lời mời gửi Đức Anh' }));

    await waitFor(() => expect(friendApi.cancelFriendRequest).toHaveBeenCalledWith('r-out'));
    await waitFor(() => expect(within(sent).queryByText('Đức Anh')).toBeNull());
  });

  it('a request sent a moment ago reads "vừa gửi"', async () => {
    friendApi.getFriendRequests.mockResolvedValue({
      received: [],
      sent: [{ _id: 'r-now', from: 'me', to: user('duc', 'Đức Anh'), status: 'pending', createdAt: new Date().toISOString() }],
    });
    await renderContacts('requests');
    expect(await screen.findByText('vừa gửi')).toBeTruthy();
  });

  it('a refused "Thu hồi" (accepted meanwhile) shows the server message and reloads', async () => {
    friendApi.cancelFriendRequest.mockRejectedValue(
      Object.assign(new Error('x'), { response: { data: { message: 'Không tìm thấy lời mời kết bạn' } } })
    );
    await renderContacts('requests');
    const sent = await screen.findByRole('region', { name: 'Lời mời đã gửi' });

    fireEvent.click(within(sent).getByRole('button', { name: 'Thu hồi lời mời gửi Đức Anh' }));

    await screen.findByText('Không tìm thấy lời mời kết bạn');
    expect(friendApi.getFriendRequests).toHaveBeenCalledTimes(2);
  });

  it('the name opens the profile card', async () => {
    await renderContacts('requests');
    fireEvent.click(await screen.findByRole('button', { name: 'Xem thông tin Quốc Bảo' }));
    await waitFor(() => expect(userApi.getProfileCard).toHaveBeenCalledWith('quoc'));
  });
});

describe('Contacts: Tìm bạn', () => {
  it('shows the mutual friends of a result, and the result opens its card', async () => {
    userApi.getUsers.mockResolvedValue([
      { _id: 'tuan', username: 'tuan', displayName: 'Tuấn Anh', mutualFriendCount: 2 },
      { _id: 'lan', username: 'lan', displayName: 'Lan', mutualFriendCount: 0 },
    ]);
    await renderContacts('search');

    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm người dùng' }), { target: { value: 'an' } });

    expect(await screen.findByText('@tuan · 2 bạn chung', {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByText('@lan')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xem thông tin Tuấn Anh' }));
    await waitFor(() => expect(userApi.getProfileCard).toHaveBeenCalledWith('tuan'));
  });
});
