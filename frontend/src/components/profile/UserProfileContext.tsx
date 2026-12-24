'use client';

import React, { createContext, useCallback, useContext, useState } from 'react';
import { UserProfileModal, type UserProfileModalProps } from './UserProfileModal';

// Opens the "Thông tin tài khoản" card of a user; a no-op outside the provider
const OpenProfileContext = createContext<(userId: string) => void>(() => {});

export const useOpenProfile = () => useContext(OpenProfileContext);

type ProviderProps = Omit<UserProfileModalProps, 'userId' | 'onClose' | 'onOpenProfile'> & {
  children: React.ReactNode;
};

/**
 * One profile card for the whole app (VeltraClientApp): any list calls `useOpenProfile()(id)`.
 * Keyed by user id, so opening another user (a mutual friend) starts fresh.
 */
export const UserProfileProvider: React.FC<ProviderProps> = ({ children, ...modalProps }) => {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = useCallback((userId: string) => setOpenId(userId), []);
  const close = useCallback(() => setOpenId(null), []);

  return (
    <OpenProfileContext.Provider value={open}>
      {children}
      {openId && (
        <UserProfileModal key={openId} userId={openId} onClose={close} onOpenProfile={open} {...modalProps} />
      )}
    </OpenProfileContext.Provider>
  );
};
