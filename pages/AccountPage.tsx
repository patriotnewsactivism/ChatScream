/**
 * AccountPage — password recovery, session management and MFA (item 25).
 *
 * Password recovery reuses the existing reset flow (AuthContext
 * sendResetEmail -> /reset-password); this page is the in-app entry point
 * for it. Sessions come from GET /api/account/sessions; revoking one uses
 * its hashed id, never the raw token. MFA setup shows the TOTP secret and
 * QR code exactly once — the server never returns the secret again.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  KeyRound,
  Loader2,
  LogOut,
  MonitorSmartphone,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import {
  disableMfa,
  listAccountSessions,
  revokeAccountSession,
  revokeOtherSessions,
  setupMfa,
  verifyMfa,
  type AccountSession,
} from '../services/accountApi';
import { t } from '../services/i18n';

const AccountPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, userProfile, sessionToken, sendResetEmail, logout, refreshProfile } = useAuth();
  const [sessions, setSessions] = useState<AccountSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState('');
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [resetSent, setResetSent] = useState(false);
  const [resetError, setResetError] = useState('');
  const [resetBusy, setResetBusy] = useState(false);

  // Local state so enable/disable reflects immediately; seeded from the
  // profile and refreshed after each change.
  const [mfaEnabled, setMfaEnabled] = useState<boolean | null>(null);
  const effectiveMfaEnabled = mfaEnabled ?? Boolean(userProfile?.mfa?.enabled);
  const [mfaSetup, setMfaSetup] = useState<{ otpauthUrl: string; secret: string } | null>(null);
  const [mfaQr, setMfaQr] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState('');
  const [mfaMessage, setMfaMessage] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [disablePassword, setDisablePassword] = useState('');

  const loadSessions = useCallback(async () => {
    if (!sessionToken) return;
    setSessionsLoading(true);
    setSessionsError('');
    try {
      const result = await listAccountSessions(sessionToken);
      setSessions(result.sessions);
    } catch (err) {
      setSessionsError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setSessionsLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleResetEmail = async () => {
    if (!user?.email) return;
    setResetBusy(true);
    setResetError('');
    try {
      await sendResetEmail(user.email);
      setResetSent(true);
    } catch (err) {
      setResetError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setResetBusy(false);
    }
  };

  const handleRevoke = async (id: string) => {
    if (!sessionToken) return;
    setRevokingId(id);
    try {
      await revokeAccountSession(id, sessionToken);
      setSessions((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      setSessionsError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setRevokingId(null);
    }
  };

  const handleRevokeOthers = async () => {
    if (!sessionToken) return;
    try {
      await revokeOtherSessions(sessionToken);
      await loadSessions();
    } catch (err) {
      setSessionsError(err instanceof Error ? err.message : t('common.error'));
    }
  };

  const handleMfaSetup = async () => {
    if (!sessionToken) return;
    setMfaBusy(true);
    setMfaError('');
    setMfaMessage('');
    try {
      const result = await setupMfa(sessionToken);
      setMfaSetup(result);
      setMfaQr(await QRCode.toDataURL(result.otpauthUrl, { width: 192, margin: 1 }));
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setMfaBusy(false);
    }
  };

  const handleMfaVerify = async () => {
    if (!sessionToken) return;
    setMfaBusy(true);
    setMfaError('');
    try {
      await verifyMfa(mfaCode, sessionToken);
      setMfaEnabled(true);
      void refreshProfile();
      setMfaSetup(null);
      setMfaQr('');
      setMfaCode('');
      setMfaMessage('Two-factor authentication is enabled for this account.');
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setMfaBusy(false);
    }
  };

  const handleMfaDisable = async () => {
    if (!sessionToken) return;
    setMfaBusy(true);
    setMfaError('');
    try {
      await disableMfa(
        { code: disableCode || undefined, password: disablePassword || undefined },
        sessionToken,
      );
      setMfaEnabled(false);
      void refreshProfile();
      setDisableCode('');
      setDisablePassword('');
      setMfaMessage('Two-factor authentication is disabled.');
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setMfaBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-dark-950 text-white p-4 md:p-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <button
          onClick={() => navigate('/dashboard')}
          className="inline-flex items-center gap-1.5 text-sm text-gray-400 hover:text-white"
        >
          <ArrowLeft size={14} /> Back to dashboard
        </button>
        <div>
          <h1 className="text-3xl font-bold">{t('account.title')}</h1>
          <p className="text-gray-400 text-sm mt-1">
            Signed in as {user?.email || 'unknown'} · {userProfile?.subscription?.plan || 'free'}{' '}
            plan
          </p>
        </div>

        {/* Password recovery */}
        <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70" aria-labelledby="pw-heading">
          <h2 id="pw-heading" className="font-semibold flex items-center gap-2">
            <KeyRound size={18} className="text-brand-400" /> {t('account.passwordRecovery')}
          </h2>
          <p className="text-sm text-gray-400 mt-1">{t('account.passwordRecovery.body')}</p>
          {resetSent ? (
            <p className="text-sm text-emerald-400 mt-3" role="status">
              Reset link sent to {user?.email}. Check your inbox (and spam folder).
            </p>
          ) : (
            <button
              onClick={() => void handleResetEmail()}
              disabled={resetBusy || !user?.email}
              className="mt-3 px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-500 font-semibold text-sm disabled:opacity-50"
            >
              {resetBusy ? <Loader2 size={16} className="animate-spin" /> : 'Send reset link'}
            </button>
          )}
          {resetError && <p className="text-sm text-red-400 mt-2" role="alert">{resetError}</p>}
        </section>

        {/* Sessions */}
        <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70" aria-labelledby="sessions-heading">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h2 id="sessions-heading" className="font-semibold flex items-center gap-2">
              <MonitorSmartphone size={18} className="text-brand-400" /> {t('account.sessions')}
            </h2>
            <button
              onClick={() => void handleRevokeOthers()}
              className="text-xs px-3 py-1.5 rounded-lg border border-gray-700 hover:border-red-500 text-gray-300"
            >
              Sign out everywhere else
            </button>
          </div>
          <p className="text-sm text-gray-400 mt-1">{t('account.sessions.body')}</p>
          {sessionsLoading ? (
            <p className="text-sm text-gray-500 mt-3 flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" /> {t('common.loading')}
            </p>
          ) : sessionsError ? (
            <p className="text-sm text-red-400 mt-3" role="alert">{sessionsError}</p>
          ) : sessions.length === 0 ? (
            <p className="text-sm text-gray-500 mt-3">No active sessions found.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {sessions.map((session) => (
                <li
                  key={session.id}
                  className="flex items-center gap-3 bg-dark-900 border border-gray-800 rounded-lg px-3 py-2 text-sm"
                >
                  <span className="font-mono text-gray-300">{session.tokenPreview}</span>
                  <span className="text-gray-500 text-xs">
                    expires {new Date(session.expiresAt).toLocaleString()}
                  </span>
                  {session.current ? (
                    <span className="ml-auto text-xs font-bold text-emerald-400">This device</span>
                  ) : (
                    <button
                      onClick={() => void handleRevoke(session.id)}
                      disabled={revokingId === session.id}
                      className="ml-auto text-xs px-2 py-1 rounded bg-red-600/20 text-red-400 hover:bg-red-600/30 disabled:opacity-50"
                    >
                      {revokingId === session.id ? 'Revoking…' : 'Revoke'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* MFA */}
        <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70" aria-labelledby="mfa-heading">
          <h2 id="mfa-heading" className="font-semibold flex items-center gap-2">
            {effectiveMfaEnabled ? (
              <ShieldCheck size={18} className="text-emerald-400" />
            ) : (
              <ShieldOff size={18} className="text-gray-400" />
            )}
            {t('account.mfa')}
          </h2>
          <p className="text-sm text-gray-400 mt-1">{t('account.mfa.body')}</p>
          {mfaMessage && <p className="text-sm text-emerald-400 mt-2" role="status">{mfaMessage}</p>}
          {mfaError && <p className="text-sm text-red-400 mt-2" role="alert">{mfaError}</p>}

          {!effectiveMfaEnabled && !mfaSetup && (
            <button
              onClick={() => void handleMfaSetup()}
              disabled={mfaBusy}
              className="mt-3 px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-500 font-semibold text-sm disabled:opacity-50"
            >
              {mfaBusy ? 'Setting up…' : 'Set up authenticator app'}
            </button>
          )}

          {!effectiveMfaEnabled && mfaSetup && (
            <div className="mt-3 space-y-3">
              <p className="text-sm text-yellow-300">
                Scan this code once, then enter the 6-digit code below. The secret is shown
                only here — keep it somewhere safe.
              </p>
              {mfaQr && (
                <img
                  src={mfaQr}
                  alt="Scan with your authenticator app to add ChatScream"
                  className="w-48 h-48 bg-white rounded-xl p-2"
                />
              )}
              <p className="text-xs text-gray-500 font-mono break-all">
                Secret: {mfaSetup.secret}
              </p>
              <div className="flex gap-2">
                <input
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  inputMode="numeric"
                  aria-label="Authenticator code"
                  className="bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm w-32 font-mono"
                />
                <button
                  onClick={() => void handleMfaVerify()}
                  disabled={mfaBusy || mfaCode.length !== 6}
                  className="px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-500 font-semibold text-sm disabled:opacity-50"
                >
                  Verify and enable
                </button>
              </div>
            </div>
          )}

          {effectiveMfaEnabled && (
            <div className="mt-3 space-y-3">
              <p className="text-sm text-emerald-400">Two-factor authentication is enabled.</p>
              <p className="text-xs text-gray-500">
                MFA sign-in challenge is not enforced yet — enabling records the
                authenticator and the login challenge is still being wired. Disabling
                needs a current code or your password.
              </p>
              <div className="flex gap-2 flex-wrap">
                <input
                  value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="Authenticator code"
                  inputMode="numeric"
                  aria-label="Current authenticator code"
                  className="bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm w-40 font-mono"
                />
                <input
                  value={disablePassword}
                  onChange={(e) => setDisablePassword(e.target.value)}
                  placeholder="or your password"
                  type="password"
                  aria-label="Your password"
                  className="bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm w-48"
                />
                <button
                  onClick={() => void handleMfaDisable()}
                  disabled={mfaBusy || (!disableCode && !disablePassword)}
                  className="px-4 py-2 rounded-lg bg-red-600/20 border border-red-500/40 text-red-300 hover:bg-red-600/30 font-semibold text-sm disabled:opacity-50"
                >
                  Disable two-factor
                </button>
              </div>
            </div>
          )}
        </section>

        <button
          onClick={async () => {
            await logout();
            navigate('/');
          }}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-dark-800 border border-gray-700 hover:border-red-500 text-sm"
        >
          <LogOut size={16} /> Sign out
        </button>
      </div>
    </div>
  );
};

export default AccountPage;
