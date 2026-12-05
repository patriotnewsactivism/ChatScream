import { z } from 'zod';

const clientEnvSchema = z.object({
  VITE_SENTRY_DSN: z.string().min(1).optional(),
  // Item 26: release tag for error monitoring, e.g. chatscream@<git sha>.
  // Set by CI / the staging deploy script; defaults to the app version.
  VITE_SENTRY_RELEASE: z.string().min(1).optional(),
  VITE_API_BASE_URL: z.string().url().optional(),
  VITE_FUNCTIONS_BASE_URL: z.string().url().optional(),
  // Guest-camera TURN fallback (Phase 2, item 9). The server-issued ICE
  // list (GET /api/rtc/ice-servers) wins when reachable; these env vars are
  // the offline fallback. Never put a production TURN credential here —
  // prefer TURN_SECRET on the server so credentials are time-limited.
  VITE_TURN_URLS: z.string().min(1).optional(),
  VITE_TURN_USERNAME: z.string().min(1).optional(),
  VITE_TURN_CREDENTIAL: z.string().min(1).optional(),
});

const normalizeEnvValue = (value?: string) => {
  if (!value) return undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
};

export const loadClientEnv = (env: Record<string, string | undefined>) => {
  const parsed = clientEnvSchema.safeParse({
    VITE_SENTRY_DSN: normalizeEnvValue(env.VITE_SENTRY_DSN),
    VITE_SENTRY_RELEASE: normalizeEnvValue(env.VITE_SENTRY_RELEASE),
    VITE_API_BASE_URL: normalizeEnvValue(env.VITE_API_BASE_URL),
    VITE_FUNCTIONS_BASE_URL: normalizeEnvValue(env.VITE_FUNCTIONS_BASE_URL),
    VITE_TURN_URLS: normalizeEnvValue(env.VITE_TURN_URLS),
    VITE_TURN_USERNAME: normalizeEnvValue(env.VITE_TURN_USERNAME),
    VITE_TURN_CREDENTIAL: normalizeEnvValue(env.VITE_TURN_CREDENTIAL),
  });

  if (!parsed.success) {
    const errorMessage = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid client environment configuration: ${errorMessage}`);
  }

  return parsed.data;
};

const rawImportEnv = import.meta.env as unknown as Record<string, string | undefined>;

export const clientEnv = loadClientEnv(rawImportEnv);
