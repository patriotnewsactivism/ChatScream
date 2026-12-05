/**
 * teamRoles — team access roles for ChatScream (Assembly Bible item 25).
 *
 * Roles, in decreasing privilege:
 * - owner: everything, including billing, team management and deletion.
 * - producer: run the show (go live, scenes, guests, moderators) and manage
 *   recordings/schedules, but no billing or team changes.
 * - director: operate the live switcher (scenes, preview/program, guests,
 *   markers) but cannot start/stop the broadcast or change settings.
 * - guest: join as a camera/microphone only; no studio controls at all.
 *
 * The checks here are the UI/authorisation layer. Server routes enforce the
 * same matrix again (server/item25.js) — a modified client must not be able
 * to escalate by calling the API directly.
 */

export type TeamRole = 'owner' | 'producer' | 'director' | 'guest';

/** Actions the studio gates on a team role. */
export type TeamAction =
  | 'broadcast.start' // go live / stop the broadcast
  | 'broadcast.rejoin' // rejoin a still-live session
  | 'scene.edit' // add / rename / delete / reorder scenes
  | 'scene.switch' // switch the live scene, preview/program take
  | 'guest.invite' // create guest invites, admit / deny / kick guests
  | 'guest.remoteControl' // remote mic/camera/flip requests to a guest
  | 'recording.start' // start / stop local recording, save clips
  | 'recording.manage' // delete / export recordings
  | 'schedule.manage' // create / edit / delete stream schedules
  | 'chat.moderate' // pin / hide / block / reply in unified chat
  | 'scream.moderate' // approve / reject / mute scream alerts
  | 'settings.edit' // branding, graphics, destinations, audio routing
  | 'billing.manage' // upgrade / cancel / invoices
  | 'team.manage' // invite, change roles, remove members
  | 'admin.manage' // user management, system health, cost reports
  | 'account.delete' // delete the account / workspace
  | 'support.request'; // file a support request

export const TEAM_ROLES: TeamRole[] = ['owner', 'producer', 'director', 'guest'];

export const TEAM_ROLE_LABELS: Record<TeamRole, string> = {
  owner: 'Owner',
  producer: 'Producer',
  director: 'Director',
  guest: 'Guest',
};

export const TEAM_ROLE_DESCRIPTIONS: Record<TeamRole, string> = {
  owner: 'Full control: billing, team, settings and account deletion.',
  producer: 'Runs the show: go live, scenes, guests, recording and schedules.',
  director: 'Operates the live switcher: scenes, takes and guest cameras.',
  guest: 'Joins as a camera and microphone only. No studio controls.',
};

const ROLE_PERMISSIONS: Record<TeamRole, ReadonlySet<TeamAction>> = {
  owner: new Set<TeamAction>([
    'broadcast.start',
    'broadcast.rejoin',
    'scene.edit',
    'scene.switch',
    'guest.invite',
    'guest.remoteControl',
    'recording.start',
    'recording.manage',
    'schedule.manage',
    'chat.moderate',
    'scream.moderate',
    'settings.edit',
    'billing.manage',
    'team.manage',
    'admin.manage',
    'account.delete',
    'support.request',
  ]),
  producer: new Set<TeamAction>([
    'broadcast.start',
    'broadcast.rejoin',
    'scene.edit',
    'scene.switch',
    'guest.invite',
    'guest.remoteControl',
    'recording.start',
    'recording.manage',
    'schedule.manage',
    'chat.moderate',
    'scream.moderate',
    'settings.edit',
    'support.request',
  ]),
  director: new Set<TeamAction>([
    'scene.switch',
    'guest.invite',
    'guest.remoteControl',
    'recording.start',
    'schedule.manage',
    'chat.moderate',
    'support.request',
  ]),
  guest: new Set<TeamAction>(['support.request']),
};

/** True when `role` may perform `action`. Unknown roles get nothing. */
export const can = (role: string | null | undefined, action: TeamAction): boolean => {
  if (!role) return false;
  const permissions = ROLE_PERMISSIONS[role as TeamRole];
  return Boolean(permissions?.has(action));
};

/** The actions a role may perform, in a stable order. */
export const actionsForRole = (role: TeamRole): TeamAction[] =>
  [...(ROLE_PERMISSIONS[role] ?? [])] as TeamAction[];

/** True when `role` is the workspace owner. */
export const isOwner = (role: string | null | undefined): boolean => role === 'owner';

/** Normalise a stored role value; unknown values fall back to guest. */
export const normalizeRole = (value: unknown): TeamRole => {
  const key = String(value ?? '').trim().toLowerCase();
  return (TEAM_ROLES as string[]).includes(key) ? (key as TeamRole) : 'guest';
};

export interface TeamMember {
  uid: string;
  email: string;
  displayName?: string;
  role: TeamRole;
  invitedAt?: string;
  joinedAt?: string | null;
}

/** The permission matrix, for the Team page's role table. */
export const PERMISSION_MATRIX: Array<{ action: TeamAction; label: string }> = [
  { action: 'broadcast.start', label: 'Go live / stop broadcast' },
  { action: 'broadcast.rejoin', label: 'Rejoin a live session' },
  { action: 'scene.edit', label: 'Edit scenes' },
  { action: 'scene.switch', label: 'Switch scenes / take' },
  { action: 'guest.invite', label: 'Invite and manage guests' },
  { action: 'guest.remoteControl', label: 'Remote guest mic / camera' },
  { action: 'recording.start', label: 'Record and save clips' },
  { action: 'recording.manage', label: 'Manage recordings' },
  { action: 'schedule.manage', label: 'Manage schedules' },
  { action: 'chat.moderate', label: 'Moderate chat' },
  { action: 'scream.moderate', label: 'Moderate scream alerts' },
  { action: 'settings.edit', label: 'Edit studio settings' },
  { action: 'billing.manage', label: 'Manage billing' },
  { action: 'team.manage', label: 'Manage team' },
  { action: 'admin.manage', label: 'Administration' },
  { action: 'account.delete', label: 'Delete account' },
  { action: 'support.request', label: 'File support requests' },
];
