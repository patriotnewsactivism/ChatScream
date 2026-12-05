/**
 * SupportPage — in-app diagnostics + support requests (item 25).
 *
 * Diagnostics reuses the existing BackendStatusCard (the diagnostics view
 * the app already had) and adds the server context from GET /api/diagnostics.
 * A support request can attach a small diagnostics snapshot so support sees
 * the same facts the user sees. Requests persist server-side
 * (server/data/support-requests.json); the user can read their own.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Loader2, LifeBuoy, Stethoscope } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import BackendStatusCard from '../components/BackendStatusCard';
import {
  fileSupportRequest,
  getDiagnostics,
  listSupportRequests,
  type SupportRequest,
} from '../services/accountApi';
import { t } from '../services/i18n';

const CATEGORIES = ['general', 'broadcast', 'billing', 'account', 'bug'];

const SupportPage: React.FC = () => {
  const navigate = useNavigate();
  const { sessionToken } = useAuth();
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [category, setCategory] = useState('general');
  const [attachDiagnostics, setAttachDiagnostics] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [requests, setRequests] = useState<SupportRequest[]>([]);
  const [serverInfo, setServerInfo] = useState<{
    service: string;
    time: string;
    node: string;
    uptimeSeconds: number;
    memoryMb: number;
  } | null>(null);

  const load = useCallback(async () => {
    if (!sessionToken) return;
    try {
      const [requestsResult, diagnosticsResult] = await Promise.allSettled([
        listSupportRequests(sessionToken),
        getDiagnostics(sessionToken),
      ]);
      if (requestsResult.status === 'fulfilled') setRequests(requestsResult.value.requests);
      if (diagnosticsResult.status === 'fulfilled') setServerInfo(diagnosticsResult.value);
    } catch {
      // diagnostics are best-effort; the form still works without them
    }
  }, [sessionToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSubmit = async () => {
    if (!sessionToken || !subject.trim() || !message.trim()) return;
    setBusy(true);
    setError('');
    try {
      await fileSupportRequest(
        {
          subject: subject.trim(),
          message: message.trim(),
          category,
          diagnostics: attachDiagnostics
            ? {
                userAgent: navigator.userAgent,
                url: window.location.href,
                server: serverInfo,
              }
            : undefined,
        },
        sessionToken,
      );
      setSubject('');
      setMessage('');
      setSent(true);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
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
        <h1 className="text-3xl font-bold flex items-center gap-2">
          <LifeBuoy size={28} className="text-brand-400" /> {t('support.title')}
        </h1>
        {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
        {sent && (
          <p className="text-sm text-emerald-400" role="status">
            Request sent. We will reply to your account email.
          </p>
        )}

        {/* Diagnostics */}
        <section aria-labelledby="diag-heading">
          <h2 id="diag-heading" className="font-semibold flex items-center gap-2 mb-3">
            <Stethoscope size={18} className="text-brand-400" /> {t('support.diagnostics')}
          </h2>
          <BackendStatusCard />
          {serverInfo && (
            <p className="text-xs text-gray-500 mt-2">
              Server: {serverInfo.service} · Node {serverInfo.node} · up{' '}
              {Math.round(serverInfo.uptimeSeconds / 60)} min · {serverInfo.memoryMb} MB ·{' '}
              {new Date(serverInfo.time).toLocaleString()}
            </p>
          )}
        </section>

        {/* Request form */}
        <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70" aria-labelledby="request-heading">
          <h2 id="request-heading" className="font-semibold">{t('support.request')}</h2>
          <div className="space-y-3 mt-3">
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Subject"
              aria-label="Subject"
              className="w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              aria-label="Category"
              className="w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="What happened? What did you expect?"
              aria-label="Message"
              rows={5}
              className="w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm"
            />
            <label className="flex items-center gap-2 text-sm text-gray-400">
              <input
                type="checkbox"
                checked={attachDiagnostics}
                onChange={(e) => setAttachDiagnostics(e.target.checked)}
                className="rounded"
              />
              Attach diagnostics (browser, page, server info)
            </label>
            <button
              onClick={() => void handleSubmit()}
              disabled={busy || !subject.trim() || !message.trim()}
              className="px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-500 font-semibold text-sm disabled:opacity-50"
            >
              {busy ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                t('support.request')
              )}
            </button>
          </div>
        </section>

        {/* Own requests */}
        {requests.length > 0 && (
          <section className="p-5 rounded-xl border border-gray-800 bg-dark-800/70" aria-labelledby="mine-heading">
            <h2 id="mine-heading" className="font-semibold">Your requests</h2>
            <ul className="mt-3 space-y-2">
              {requests.map((request) => (
                <li
                  key={request.id}
                  className="bg-dark-900 border border-gray-800 rounded-lg px-3 py-2 text-sm"
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold">{request.subject}</span>
                    <span className="text-xs uppercase text-gray-500">{request.category}</span>
                    <span className="text-xs font-bold uppercase text-brand-300">
                      {request.status}
                    </span>
                    <span className="text-xs text-gray-500 ml-auto">
                      {new Date(request.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-gray-400 text-sm mt-1 whitespace-pre-wrap">{request.message}</p>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
};

export default SupportPage;
