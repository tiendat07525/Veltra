import { useCallback, useEffect, useRef, useState } from 'react';
import { userService } from '@/services/api/user.service';
import { friendService } from '@/services/api/friend.service';
import { socketService } from '@/services/socket/socket.service';
import type { ProfileCard, UserUpdatedEvent } from '@/types/user';
import type { FriendChangedEvent } from '@/types/friend';

export type ProfileAction = 'send' | 'accept' | 'decline' | 'cancel' | 'remove';

const FALLBACK: Record<ProfileAction, string> = {
  send: 'Không thể gửi lời mời kết bạn',
  accept: 'Không thể chấp nhận lời mời',
  decline: 'Không thể từ chối lời mời',
  cancel: 'Không thể thu hồi lời mời',
  remove: 'Không thể hủy kết bạn',
};

const LOAD_ERROR = 'Không thể tải thông tin người dùng';

function messageOf(err: unknown, fallback: string): string {
  const res = (err as { response?: { data?: { message?: unknown } } })?.response;
  const message = res?.data?.message;
  // No server message (network error, …): the Vietnamese fallback, never Axios' English text
  return typeof message === 'string' && message ? message : fallback;
}

interface State {
  card: ProfileCard | null;
  loading: boolean;
  error: string | null;
}

/**
 * The profile card of one user (GET /users/:id) for UserProfileModal, kept current: re-read
 * after my own friend actions, on `friend:changed` about that user (the other side, or another
 * tab of mine), and on reconnect; name / avatar from `user:updated`. Mounted per user id
 * (the modal is keyed by it), so a new id starts fresh.
 */
export function useUserProfile(userId: string) {
  const [state, setState] = useState<State>({ card: null, loading: true, error: null });
  const [busy, setBusy] = useState<ProfileAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Only the newest read may write (a slow older answer never overwrites a newer one)
  const generation = useRef(0);

  const read = useCallback(() => {
    const gen = ++generation.current;
    userService
      .getProfileCard(userId)
      .then((card) => {
        if (gen === generation.current) setState({ card, loading: false, error: null });
      })
      .catch((err: unknown) => {
        if (gen !== generation.current) return;
        // A failed background re-read keeps what is shown
        setState((prev) => (prev.card ? prev : { card: null, loading: false, error: messageOf(err, LOAD_ERROR) }));
      });
  }, [userId]);

  useEffect(() => {
    const gen = ++generation.current;
    userService
      .getProfileCard(userId)
      .then((card) => {
        if (gen === generation.current) setState({ card, loading: false, error: null });
      })
      .catch((err: unknown) => {
        if (gen === generation.current) setState({ card: null, loading: false, error: messageOf(err, LOAD_ERROR) });
      });
  }, [userId]);

  useEffect(() => {
    const onFriendChanged = (event: FriendChangedEvent) => {
      if (event?.userId === userId) read();
    };
    const onUserUpdated = ({ user }: UserUpdatedEvent) => {
      if (user?._id !== userId) return;
      setState((prev) =>
        prev.card
          ? {
              ...prev,
              card: {
                ...prev.card,
                ...(user.displayName !== undefined && { displayName: user.displayName }),
                ...(user.avatarUrl !== undefined && { avatarUrl: user.avatarUrl }),
              },
            }
          : prev
      );
    };
    const onConnect = () => read();
    socketService.on('friend:changed', onFriendChanged);
    socketService.on('user:updated', onUserUpdated);
    socketService.on('connect', onConnect);
    return () => {
      socketService.off('friend:changed', onFriendChanged);
      socketService.off('user:updated', onUserUpdated);
      socketService.off('connect', onConnect);
    };
  }, [userId, read]);

  const retry = useCallback(() => {
    setState({ card: null, loading: true, error: null });
    read();
  }, [read]);

  // One action at a time; the card is re-read whatever happened (a 404 means the other user
  // acted first: the new state is shown). Resolves false when it failed (error shown).
  const run = useCallback(
    async (action: ProfileAction, call: () => Promise<unknown>) => {
      if (busy) return false;
      setBusy(action);
      setActionError(null);
      try {
        await call();
        return true;
      } catch (err: unknown) {
        setActionError(messageOf(err, FALLBACK[action]));
        return false;
      } finally {
        setBusy(null);
        read();
      }
    },
    [busy, read]
  );

  const card = state.card;
  const requestId = card?.requestId;

  return {
    ...state,
    retry,
    busy,
    actionError,
    clearActionError: () => setActionError(null),
    sendRequest: () => run('send', () => friendService.sendFriendRequest(userId)),
    accept: () => (requestId ? run('accept', () => friendService.acceptFriendRequest(requestId)) : Promise.resolve(false)),
    decline: () => (requestId ? run('decline', () => friendService.declineFriendRequest(requestId)) : Promise.resolve(false)),
    cancel: () => (requestId ? run('cancel', () => friendService.cancelFriendRequest(requestId)) : Promise.resolve(false)),
    // ConfirmDialog shows the error: rejects instead of setting actionError
    remove: async () => {
      setBusy('remove');
      try {
        await friendService.removeFriend(userId);
      } catch (err: unknown) {
        throw new Error(messageOf(err, FALLBACK.remove));
      } finally {
        setBusy(null);
        read();
      }
    },
  };
}
