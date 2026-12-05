/**
 * TeamPage — workspace roles: owner, producer, director, guest (item 25).
 *
 * Every user owns their workspace. The owner invites people who already
 * have a ChatScream account (there is no invite-email provider, so an
 * unknown email is reported plainly instead of pretending to send).
 * The permission matrix below is the same one services/teamRoles.ts
 * enforces in the UI; the server enforces team management as owner-only.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Check, Loader2, Trash2, UserPlus, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  inviteTeamMember,
  listTeam,
  removeTeamMember,
  setTeamMemberRole,
} from '../services/accountApi';
import {
  can,
  PERMISSION_MATRIX,
  TEAM_ROLES,
  TEAM_ROLE_DESCRIPTIONS,
  TEAM_ROLE_LABELS,
  type TeamMember,
  type TeamRole,
} from '../services/teamRoles';
import { t } from '../services/i18n';

const INVITABLE_ROLES: TeamRole[] = ['producer', 'director', 'guest'];

const TeamPage: React.FC = () => {
  const navigate = useNavigate();
  const { sessionToken, userProfile } = useAuth();
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<TeamRole>('producer');
  const [inviting, setInviting] = useState(false);

  const myRole: TeamRole = userProfile?.teamOwnerUid
    ? ((userProfile.teamRole as TeamRole) || 'guest')
    : 'owner';
  const isWorkspaceOwner = !userProfile?.teamOwnerUid;

  const load = useCallback(async () => {
    if (!sessionToken) return;
    setLoading(true);
    setError('');
    try {
      const result = await listTeam(sessionToken);
      setMembers(result.members);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleInvite = async () => {
    if (!sessionToken || !inviteEmail.trim()) return;
    setInviting(true);
    setError('');
    setMessage('');
    try {
      const result = await inviteTeamMember(inviteEmail.trim(), inviteRole, sessionToken);
      setMessage(
        `${result.member.email} joined your workspace as ${TEAM_ROLE_LABELS[result.member.role]}.`,
      );
      setInviteEmail('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setInviting(false);
    }
  };

  const handleRoleChange = async (member: TeamMember, role: TeamRole) => {
    if (!sessionToken) return;
    setError('');
    try {
      await setTeamMemberRole(member.uid, role, sessionToken);
      setMembers((prev) => prev.map((m) => (m.uid === member.uid ? { ...m, role } : m)));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    }
  };

  const handleRemove = async (member: TeamMember) => {
    if (!sessionToken) return;
    setError('');
    try {
      await removeTeamMember(member.uid, sessionToken);
      setMembers((prev) => prev.filter((m) => m.uid !== member.uid));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    }
  };

  return (
    <div className="min-h-screen bg-dark-950 text-white p-4 md:p-8">
      <div className="max-w-4xl mx-auto space-y-6">
        <button
          onClick={() => navigate('/dashboard')}
          className="inline-flex items-center gap-1.5 text-sm text-gray-400 hover:text-white"
        >
          <ArrowLeft size={14} /> Back to dashboard
        </button>
        <div>
          <h1 className="text-3xl font-bold">{t('team.title')}</h1>
          <p className="text-gray-400 text-sm mt-1">
            Your role: {TEAM_ROLE_LABELS[myRole]} — {TEAM_ROLE_DESCRIPTIONS[myRole]}
          </p>
        </div>
        {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
        {message && <p className="text-sm text-emerald-400" role="status">{message}</p>}

        {/* Members */}
        <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70" aria-labelledby="members-heading">
          <h2 id="members-heading" className="font-semibold">Workspace members</h2>
          {loading ? (
            <p className="text-sm text-gray-500 mt-3 flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" /> {t('common.loading')}
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {members.map((member) => (
                <li
                  key={member.uid}
                  className="flex items-center gap-3 bg-dark-900 border border-gray-800 rounded-lg px-3 py-2 text-sm flex-wrap"
                >
                  <span className="font-semibold">{member.displayName || member.email}</span>
                  <span className="text-gray-500 text-xs">{member.email}</span>
                  <span className="ml-auto flex items-center gap-2">
                    {isWorkspaceOwner && member.role !== 'owner' ? (
                      <>
                        <select
                          value={member.role}
                          onChange={(e) => void handleRoleChange(member, e.target.value as TeamRole)}
                          aria-label={`Role for ${member.email}`}
                          className="bg-dark-950 border border-gray-700 rounded-lg px-2 py-1 text-sm"
                        >
                          {INVITABLE_ROLES.map((role) => (
                            <option key={role} value={role}>
                              {TEAM_ROLE_LABELS[role]}
                            </option>
                          ))}
                        </select>
                        <button
                          onClick={() => void handleRemove(member)}
                          className="p-1.5 rounded bg-red-600/20 text-red-400 hover:bg-red-600/30"
                          aria-label={`Remove ${member.email} from the workspace`}
                          title="Remove from workspace"
                        >
                          <Trash2 size={14} />
                        </button>
                      </>
                    ) : (
                      <span className="text-xs font-bold uppercase text-brand-300">
                        {TEAM_ROLE_LABELS[member.role]}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Invite */}
        {isWorkspaceOwner && (
          <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70" aria-labelledby="invite-heading">
            <h2 id="invite-heading" className="font-semibold flex items-center gap-2">
              <UserPlus size={18} className="text-brand-400" /> {t('team.invite')}
            </h2>
            <p className="text-sm text-gray-400 mt-1">
              Invite someone who already has a ChatScream account. They join your
              workspace immediately with the role you choose — no email is sent.
            </p>
            <div className="flex gap-2 flex-wrap mt-3">
              <input
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="teammate@example.com"
                type="email"
                aria-label="Teammate email"
                className="bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm flex-1 min-w-[220px]"
              />
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as TeamRole)}
                aria-label="Invite role"
                className="bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm"
              >
                {INVITABLE_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {TEAM_ROLE_LABELS[role]}
                  </option>
                ))}
              </select>
              <button
                onClick={() => void handleInvite()}
                disabled={inviting || !inviteEmail.trim()}
                className="px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-500 font-semibold text-sm disabled:opacity-50"
              >
                {inviting ? 'Inviting…' : 'Invite'}
              </button>
            </div>
            <p className="text-xs text-gray-500 mt-2">{TEAM_ROLE_DESCRIPTIONS[inviteRole]}</p>
          </section>
        )}

        {/* Permission matrix */}
        <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70 overflow-x-auto" aria-labelledby="matrix-heading">
          <h2 id="matrix-heading" className="font-semibold mb-3">What each role can do</h2>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-gray-400 text-xs uppercase">
                <th className="py-1 pr-3 font-medium">Action</th>
                {TEAM_ROLES.map((role) => (
                  <th key={role} className="py-1 px-2 font-medium">
                    {TEAM_ROLE_LABELS[role]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PERMISSION_MATRIX.map(({ action, label }) => (
                <tr key={action} className="border-t border-gray-800">
                  <td className="py-1.5 pr-3 text-gray-300">{label}</td>
                  {TEAM_ROLES.map((role) => (
                    <td key={role} className="py-1.5 px-2">
                      {can(role, action) ? (
                        <Check size={14} className="text-emerald-400" aria-label={`${TEAM_ROLE_LABELS[role]} can: ${label}`} />
                      ) : (
                        <X size={14} className="text-gray-700" aria-label={`${TEAM_ROLE_LABELS[role]} cannot: ${label}`} />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
};

export default TeamPage;
