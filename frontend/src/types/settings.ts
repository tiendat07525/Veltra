// Incoming-call ringtones (same list as RINGTONES in backend/src/users/schemas/user.schema.ts;
// sounds in lib/call-tones.ts)
export const RINGTONES = ['default', 'chime', 'soft', 'pulse', 'marimba'] as const;
export type Ringtone = (typeof RINGTONES)[number];

export const RINGTONE_LABELS: Record<Ringtone, string> = {
  default: 'Mặc định',
  chime: 'Chuông ngân',
  soft: 'Nhẹ nhàng',
  pulse: 'Dồn dập',
  marimba: 'Marimba',
};

// The signed-in user's preferences (backend/src/settings), synced across devices
export interface UserSettings {
  notifications: {
    // System notifications while the tab is hidden (browser permission is separate)
    browser: boolean;
    // Sound for new messages
    sound: boolean;
    // No sound, no browser notifications (badges stay)
    doNotDisturb: boolean;
    // Incoming calls (follows sound / doNotDisturb / mute)
    ringtone: Ringtone;
  };
  chat: {
    // true: Enter sends, Shift+Enter new line; false: Ctrl/Cmd+Enter sends, Enter new line
    enterToSend: boolean;
  };
  call: {
    // Emotion analysis of my camera in video calls: null = never asked (the first video call asks),
    // true = agreed, false = refused / turned off (message_logic.md §9 Emotion)
    emotion: boolean | null;
  };
  // No sound / browser notifications, not counted in the badges
  mutedConversationIds: string[];
}

export interface UserSettingsPatch {
  notifications?: Partial<UserSettings['notifications']>;
  chat?: Partial<UserSettings['chat']>;
  // "Never asked" cannot be set back
  call?: { emotion?: boolean };
}

export const DEFAULT_SETTINGS: UserSettings = {
  notifications: { browser: true, sound: true, doNotDisturb: false, ringtone: 'default' },
  chat: { enterToSend: true },
  call: { emotion: null },
  mutedConversationIds: [],
};

export interface CurrentSession {
  createdAt: string; // UTC ISO 8601
  expiresAt: string;
  userAgent: string | null;
}
