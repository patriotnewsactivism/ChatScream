/**
 * PrivacyPage — data export, retention controls, account deletion (item 25).
 *
 * Retention: the account may shorten cloud-recording retention below the
 * plan default (never extend it). The preference is enforced by
 * server/services/recordingPolicy.js at prune time (api/recordings.js).
 * Deletion is immediate and requires the password plus typing DELETE.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Download, Loader2, Trash2 } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { buildApiUrl } from '../services/apiClient';
import {
  deleteAccount,
  getRetention,
  setRetention,
  type RetentionSettings,
} from '../services/accountApi';
import { t } from '../services/i18n';

const PrivacyPage: React.FC = () => {
  const navigate = useNavigate();
  const { sessionToken, logout } = useAuth();
  const [retention, setRetentionState] = useState<RetentionSettings | null>(null);
  const [daysInput, setDaysInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    if (!sessionToken) return;
    setLoading(true);
    try {
      const result = await getRetention(sessionToken);
      setRetentionState(result);
      setDaysInput(String(result.recordingsDays));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleExport = async () => {
    if (!sessionToken) return;
    setExporting(true);
    setError('');
    try {
      const response = await fetch(buildApiUrl('/api/users/me/export'), {
        headers: { Authorization: `Bearer ${sessionToken}` },
        credentials: 'include',
      });
      if (!response.ok) throw new Error('Export failed. Please try again.');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'chatscream-export.json';
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setExporting(false);
    }
  };

  const handleRetentionSave = async () => {
    if (!sessionToken) return;
    const days = Number(daysInput);
    if (!Number.isFinite(days) || days < 1) {
      setError('Retention must be at least 1 day.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await setRetention(days, sessionToken);
      setMessage(
        `Cloud recordings are now kept for ${result.recordingsDays} days ` +
          `(plan default ${result.planDefaultDays}). Older recordings are deleted on the next recordings check.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!sessionToken) return;
    setBusy(true);
    setError('');
    try {
      await deleteAccount({ password: deletePassword, confirm: deleteConfirm }, sessionToken);
      await logout();
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
      setBusy(false);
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
        <h1 className="text-3xl font-bold">{t('privacy.title')}</h1>
        {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
        {message && <p className="text-sm text-emerald-400" role="status">{message}</p>}

        {/* Export */}
        <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70" aria-labelledby="export-heading">
          <h2 id="export-heading" className="font-semibold flex items-center gap-2">
            <Download size={18} className="text-brand-400" /> {t('privacy.export')}
          </h2>
          <p className="text-sm text-gray-400 mt-1">
            A JSON file with your profile, usage, schedules, sessions and support
            requests. Secrets (password, MFA seed, platform tokens) are never included.
          </p>
          <button
            onClick={() => void handleExport()}
            disabled={exporting}
            className="mt-3 px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-500 font-semibold text-sm disabled:opacity-50"
          >
            {exporting ? 'Preparing…' : t('privacy.export')}
          </button>
        </section>

        {/* Retention */}
        <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70" aria-labelledby="retention-heading">
          <h2 id="retention-heading" className="font-semibold">Recording retention</h2>
          {loading || !retention ? (
            <p className="text-sm text-gray-500 mt-3 flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" /> {t('common.loading')}
            </p>
          ) : (
            <>
              <p className="text-sm text-gray-400 mt-1">
                Your {retention.plan} plan keeps cloud recordings for{' '}
                {retention.planDefaultDays} days. You can shorten that — recordings
                older than your setting are deleted automatically. You cannot extend
                it past the plan default.
              </p>
              <div className="flex gap-2 items-center mt-3 flex-wrap">
                <input
                  value={daysInput}
                  onChange={(e) => setDaysInput(e.target.value.replace(/\D/g, ''))}
                  inputMode="numeric"
                  aria-label="Recordings retention in days"
                  className="bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm w-24"
                />
                <span className="text-sm text-gray-400">days</span>
                <button
                  onClick={() => void handleRetentionSave()}
                  disabled={busy || daysInput === String(retention.recordingsDays)}
                  className="px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-500 font-semibold text-sm disabled:opacity-50"
                >
                  {t('common.save')}
                </button>
              </div>
              {retention.storedOverrideDays !== null && (
                <p className="text-xs text-gray-500 mt-2">
                  Current setting: {retention.recordingsDays} days (your override; plan
                  default {retention.planDefaultDays}).
                </p>
              )}
            </>
          )}
        </section>

        {/* Delete */}
        <section className="p-5 rounded-xl border border-red-500/40 bg-red-950/20" aria-labelledby="delete-heading">
          <h2 id="delete-heading" className="font-semibold flex items-center gap-2 text-red-300">
            <Trash2 size={18} /> {t('privacy.delete')}
          </h2>
          <p className="text-sm text-red-200/80 mt-1">
            This deletes your account, sessions and settings immediately. Recordings
            and schedules go with it. This cannot be undone — export your data first
            if you want a copy.
          </p>
          <div className="space-y-2 mt-3">
            <input
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              type="password"
              placeholder="Your password"
              aria-label="Your password"
              className="w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm"
            />
            <input
              value={deleteConfirm}
              onChange={(e) => setDeleteConfirm(e.target.value)}
              placeholder="Type DELETE to confirm"
              aria-label="Type DELETE to confirm"
              className="w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm font-mono"
            />
            <button
              onClick={() => void handleDelete()}
              disabled={busy || !deletePassword || deleteConfirm !== 'DELETE'}
              className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 font-semibold text-sm disabled:opacity-50"
            >
              {t('privacy.delete')} permanently
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};

export default PrivacyPage;
