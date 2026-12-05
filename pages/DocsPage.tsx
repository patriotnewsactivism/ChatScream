/**
 * DocsPage — tutorials, troubleshooting, keyboard shortcuts and developer
 * API documentation (item 25). Static, honest content: every endpoint
 * listed here exists in server/app.js, server/billing.js or
 * server/item25.js; nothing is documented that is not built.
 */
import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, BookOpen, Code2, Keyboard, Wrench } from 'lucide-react';
import { t } from '../services/i18n';

const TUTORIALS: Array<{ title: string; steps: string[] }> = [
  {
    title: 'Your first broadcast',
    steps: [
      'Open the Studio and turn on your camera (Camera button, bottom bar).',
      'Add a destination: Destinations tab → connect YouTube, Twitch or Facebook.',
      'Press GO LIVE. The header shows the relay-reported status — trust it, not the button.',
      'Press STOP to end. Space toggles go live too.',
    ],
  },
  {
    title: 'Invite a guest camera',
    steps: [
      'In the studio, press the Guests button to open the invite panel.',
      'Share the QR code or link. The guest joins from any browser — no app needed.',
      'Admit them from the waiting room, then Add to scene to put them on air.',
    ],
  },
  {
    title: 'Schedule a broadcast',
    steps: [
      'Dashboard → Schedule broadcast, or the Stream Scheduling panel in the studio sidebar.',
      'Pick the time and destinations. The scheduler goes live for you when the time comes.',
    ],
  },
  {
    title: 'Record and clip',
    steps: [
      'Press Record (R) to record locally; the recording downloads when you stop.',
      'Press C to save the last 30 seconds as a clip without interrupting the broadcast.',
      'Cloud recordings live under Recordings on the dashboard.',
    ],
  },
];

const TROUBLESHOOTING: Array<{ problem: string; fix: string }> = [
  {
    problem: 'Camera or microphone does not start',
    fix: 'Check the browser permission for this site (padlock icon), then reload. Another app (Zoom, OBS) may hold the camera — close it and retry.',
  },
  {
    problem: 'Stream says "Connecting…" and never goes Live',
    fix: 'The header status comes from the relay. If it stays on Connecting, your upload is too slow for the current quality or the destination rejected the key. Try a lower canvas resolution and re-check the destination in the Destinations tab.',
  },
  {
    problem: 'Guest cannot join',
    fix: 'Invite links expire. Rotate to a fresh link in the guest panel (New link) and share that. Guests need a current browser; in-app browsers (Facebook, Instagram) often block camera access.',
  },
  {
    problem: 'No sound on the stream',
    fix: 'Check the mic is unmuted (M), the mixer faders are up, and the correct microphone is selected in your OS. The mixer meters show what the broadcast actually carries.',
  },
  {
    problem: 'Forgot your password',
    fix: 'Use "Forgot password" on the sign-in page, or Account → Password recovery while signed in. Reset links expire after 15 minutes.',
  },
];

const SHORTCUTS: Array<{ keys: string; action: string }> = [
  { keys: 'Space', action: 'Go live / stop broadcast' },
  { keys: 'M', action: 'Mute / unmute microphone' },
  { keys: 'R', action: 'Start / stop recording' },
  { keys: 'C', action: 'Save the last 30 seconds as a clip' },
  { keys: 'T', action: 'Toggle auto-captions' },
  { keys: 'F', action: 'Toggle fullscreen' },
  { keys: '1–5', action: 'Switch scene by index' },
];

const API_ENDPOINTS: Array<{ method: string; path: string; auth: string; summary: string }> = [
  { method: 'GET', path: '/api/health', auth: 'public', summary: 'Service health' },
  { method: 'GET', path: '/api/ready', auth: 'public', summary: 'Readiness probe' },
  { method: 'POST', path: '/api/auth/signup', auth: 'public', summary: 'Create account' },
  { method: 'POST', path: '/api/auth/login', auth: 'public', summary: 'Sign in, returns session token' },
  { method: 'POST', path: '/api/auth/reset-password', auth: 'public', summary: 'Request a password reset link' },
  { method: 'GET', path: '/api/auth/me', auth: 'bearer', summary: 'Your own profile' },
  { method: 'GET', path: '/api/account/sessions', auth: 'bearer', summary: 'List your sessions' },
  { method: 'POST', path: '/api/account/mfa/setup', auth: 'bearer', summary: 'Start TOTP setup (secret shown once)' },
  { method: 'GET', path: '/api/billing/usage', auth: 'bearer', summary: 'Plan quotas and usage' },
  { method: 'GET', path: '/api/billing/invoices', auth: 'bearer', summary: 'Stripe invoices' },
  { method: 'POST', path: '/api/billing/create-checkout', auth: 'bearer', summary: 'Upgrade checkout session' },
  { method: 'GET', path: '/api/team', auth: 'bearer', summary: 'Workspace members' },
  { method: 'POST', path: '/api/support/requests', auth: 'bearer', summary: 'File a support request' },
  { method: 'GET', path: '/api/users/me/export', auth: 'bearer', summary: 'Download your data as JSON' },
  { method: 'GET', path: '/api/admin/costs', auth: 'admin', summary: 'Relay cost report' },
];

const DocsPage: React.FC = () => {
  const navigate = useNavigate();
  return (
    <div className="min-h-screen bg-dark-950 text-white p-4 md:p-8">
      <div className="max-w-4xl mx-auto space-y-8">
        <button
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1.5 text-sm text-gray-400 hover:text-white"
        >
          <ArrowLeft size={14} /> Back
        </button>
        <h1 className="text-3xl font-bold flex items-center gap-2">
          <BookOpen size={28} className="text-brand-400" /> {t('docs.title')}
        </h1>

        <nav aria-label="Documentation sections" className="flex gap-2 flex-wrap">
          {[
            ['#tutorials', t('docs.tutorials')],
            ['#troubleshooting', t('docs.troubleshooting')],
            ['#shortcuts', 'Keyboard shortcuts'],
            ['#api', t('docs.api')],
          ].map(([href, label]) => (
            <a
              key={href}
              href={href}
              className="px-3 py-1.5 rounded-lg bg-dark-800 border border-gray-700 hover:border-brand-500 text-sm"
            >
              {label}
            </a>
          ))}
        </nav>

        <section id="tutorials" aria-labelledby="tutorials-heading">
          <h2 id="tutorials-heading" className="text-xl font-bold mb-3">{t('docs.tutorials')}</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {TUTORIALS.map((tutorial) => (
              <article
                key={tutorial.title}
                className="p-5 rounded-xl border border-gray-800 bg-dark-800/70"
              >
                <h3 className="font-semibold">{tutorial.title}</h3>
                <ol className="list-decimal ml-5 mt-2 space-y-1 text-sm text-gray-300">
                  {tutorial.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
              </article>
            ))}
          </div>
        </section>

        <section id="troubleshooting" aria-labelledby="trouble-heading">
          <h2 id="trouble-heading" className="text-xl font-bold mb-3 flex items-center gap-2">
            <Wrench size={20} className="text-brand-400" /> {t('docs.troubleshooting')}
          </h2>
          <div className="space-y-3">
            {TROUBLESHOOTING.map((item) => (
              <article
                key={item.problem}
                className="p-4 rounded-xl border border-gray-800 bg-dark-800/70"
              >
                <h3 className="font-semibold text-sm">{item.problem}</h3>
                <p className="text-sm text-gray-400 mt-1">{item.fix}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="shortcuts" aria-labelledby="shortcuts-heading">
          <h2 id="shortcuts-heading" className="text-xl font-bold mb-3 flex items-center gap-2">
            <Keyboard size={20} className="text-brand-400" /> Keyboard shortcuts
          </h2>
          <p className="text-sm text-gray-400 mb-3">
            Studio shortcuts work when focus is not in a text field. Captions (T) and
            screen-reader labels cover the broadcast controls; the studio header, nav
            and main area are landmarks.
          </p>
          <table className="w-full text-sm">
            <tbody>
              {SHORTCUTS.map((shortcut) => (
                <tr key={shortcut.keys} className="border-t border-gray-800">
                  <td className="py-2 pr-4">
                    <kbd className="px-2 py-0.5 rounded bg-dark-800 border border-gray-700 font-mono text-xs">
                      {shortcut.keys}
                    </kbd>
                  </td>
                  <td className="py-2 text-gray-300">{shortcut.action}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section id="api" aria-labelledby="api-heading">
          <h2 id="api-heading" className="text-xl font-bold mb-3 flex items-center gap-2">
            <Code2 size={20} className="text-brand-400" /> {t('docs.api')}
          </h2>
          <p className="text-sm text-gray-400 mb-3">
            The API is a JSON HTTP API. Authenticated routes take a bearer session token
            from <code className="font-mono text-gray-300">POST /api/auth/login</code>:{' '}
            <code className="font-mono text-gray-300">Authorization: Bearer &lt;token&gt;</code>.
            Errors are JSON with a <code className="font-mono text-gray-300">message</code> field.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-gray-400 text-xs uppercase">
                  <th className="py-1 pr-3 font-medium">Method</th>
                  <th className="py-1 pr-3 font-medium">Path</th>
                  <th className="py-1 pr-3 font-medium">Auth</th>
                  <th className="py-1 font-medium">Summary</th>
                </tr>
              </thead>
              <tbody>
                {API_ENDPOINTS.map((endpoint) => (
                  <tr key={`${endpoint.method} ${endpoint.path}`} className="border-t border-gray-800">
                    <td className="py-1.5 pr-3 font-mono text-xs text-brand-300">
                      {endpoint.method}
                    </td>
                    <td className="py-1.5 pr-3 font-mono text-xs text-gray-300">
                      {endpoint.path}
                    </td>
                    <td className="py-1.5 pr-3 text-gray-500">{endpoint.auth}</td>
                    <td className="py-1.5 text-gray-400">{endpoint.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
};

export default DocsPage;
