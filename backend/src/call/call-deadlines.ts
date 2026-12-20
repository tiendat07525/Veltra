import type { CallRole } from './call.constants';

/**
 * A moment at which a call must be checked (members of the Redis ZSET call:deadlines, scored by
 * the due time in ms). Every action is a conditional finish, so acting twice, late, or on a call
 * that already ended changes nothing.
 * - ring: still ringing → missed
 * - grace: that party's socket disconnected and was not replaced → dropped / canceled
 * - lease: that party sent no call:join for PARTY_LEASE_MS → dropped / canceled
 */
export type CallDeadline =
  | { kind: 'ring'; callId: string }
  | { kind: 'grace'; callId: string; role: CallRole; socketId: string }
  | { kind: 'lease'; callId: string; role: CallRole };

const ROLES: readonly string[] = ['caller', 'callee'];

export function deadlineMember(d: CallDeadline): string {
  switch (d.kind) {
    case 'ring':
      return `ring:${d.callId}`;
    case 'grace':
      return `grace:${d.callId}:${d.role}:${d.socketId}`;
    case 'lease':
      return `lease:${d.callId}:${d.role}`;
  }
}

// null for anything this version does not know (it is dropped by the sweep)
export function parseDeadline(member: string): CallDeadline | null {
  const [kind, callId, role, ...rest] = member.split(':');
  if (!callId) return null;
  if (kind === 'ring' && role === undefined) return { kind, callId };
  if (!ROLES.includes(role)) return null;
  if (kind === 'lease' && rest.length === 0) {
    return { kind, callId, role: role as CallRole };
  }
  if (kind === 'grace' && rest.length > 0 && rest.join(':')) {
    return { kind, callId, role: role as CallRole, socketId: rest.join(':') };
  }
  return null;
}

// Every member a finished call may have left, for the parties' sockets known here
export function deadlinesOfCall(callId: string, socketIds: string[] = []) {
  const members = [
    deadlineMember({ kind: 'ring', callId }),
    deadlineMember({ kind: 'lease', callId, role: 'caller' }),
    deadlineMember({ kind: 'lease', callId, role: 'callee' }),
  ];
  for (const socketId of socketIds) {
    for (const role of ['caller', 'callee'] as const) {
      members.push(deadlineMember({ kind: 'grace', callId, role, socketId }));
    }
  }
  return members;
}
