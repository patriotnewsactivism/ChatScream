import { clientEnv } from './env';

type HttpMethod = 'POST';

const buildBaseUrl = (): string => {
  const override = clientEnv.VITE_FUNCTIONS_BASE_URL;
  if (override) return override;

  if (clientEnv.VITE_API_BASE_URL) {
    return clientEnv.VITE_API_BASE_URL;
  }

  return '';
};

const jsonHeaders = (authToken: string) => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${authToken}`,
});

async function request<T>(
  path: string,
  authToken: string,
  method: HttpMethod = 'POST',
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${buildBaseUrl()}${path}`, {
    method,
    headers: jsonHeaders(authToken),
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`AI endpoint error (${response.status}): ${text || response.statusText}`);
  }

  return response.json() as Promise<T>;
}

export interface ViralStreamPackageResponse {
  titles: string[];
  descriptions: string[];
  hashtags: string[];
  tags: string[];
}

export interface StreamMetadataResponse {
  title: string;
  description: string;
}

export interface ModerationResponse {
  isAppropriate: boolean;
  reason?: string | null;
}

export interface ChatResponsePayload {
  message: string;
  suggestions?: string[];
}

export const requestViralPackage = (
  authToken: string,
  topic: string,
  platforms: string[],
): Promise<ViralStreamPackageResponse> =>
  request('/api/ai/viral-package', authToken, 'POST', { topic, platforms });

export const requestStreamMetadata = (
  authToken: string,
  topic: string,
): Promise<StreamMetadataResponse> =>
  request('/api/ai/stream-metadata', authToken, 'POST', { topic });

export const requestModeration = (
  authToken: string,
  message: string,
): Promise<ModerationResponse> => request('/api/ai/moderation', authToken, 'POST', { message });

export const requestChatResponse = (
  authToken: string,
  viewerMessage: string,
  streamContext: string,
  previousMessages: string[],
): Promise<ChatResponsePayload> =>
  request('/api/ai/chat-response', authToken, 'POST', {
    viewerMessage,
    streamContext,
    previousMessages,
  });

export { buildBaseUrl as getFunctionsBaseUrl };

export interface ContentAnalysisResponse {
  sentiment: 'positive' | 'neutral' | 'negative';
  topics: string[];
  engagementSuggestions: string[];
  warnings: string[];
  audienceMood: string;
}

export const requestContentAnalysis = (
  authToken: string,
  recentChat: string[],
  streamTitle: string,
  streamTopic?: string,
): Promise<ContentAnalysisResponse> =>
  request('/api/ai/analyze-content', authToken, 'POST', {
    recentChat,
    streamTitle,
    streamTopic,
  });

// ── AI talent: producer, co-host, anchor, translator ─────────────────────────
// One brain (OpenRouter) behind the studio's three AI roles. The browser
// never sees a provider key; it authenticates with the user's session token
// and these routes do the model call server-side.

export interface BrainInfo {
  primary: 'openrouter' | 'deepseek' | 'gemini' | 'none';
  openrouter: { configured: boolean; model: string; fallbackModel: string };
  deepseek: { configured: boolean; model: string };
  gemini: { configured: boolean; model: string };
}

export interface ProducerSuggestionPayload {
  title: string;
  detail: string;
  confidence: number;
  actionId?: string;
}

export const requestBrainInfo = async (authToken: string): Promise<BrainInfo> => {
  const response = await fetch(`${buildBaseUrl()}/api/ai/brain`, {
    headers: jsonHeaders(authToken),
  });
  if (!response.ok) {
    throw new Error(`Brain status error (${response.status}): ${response.statusText}`);
  }
  return response.json() as Promise<BrainInfo>;
};

export const requestProducerSuggestions = (
  authToken: string,
  capability: string,
  context: Record<string, unknown>,
  prompt: string,
): Promise<{ suggestions: ProducerSuggestionPayload[]; capability: string }> =>
  request('/api/ai/producer/suggest', authToken, 'POST', { capability, context, prompt });

export const requestTranslation = (
  authToken: string,
  text: string,
  targetLang: string,
): Promise<{ ok: boolean; text?: string; reason?: string }> =>
  request('/api/ai/translate', authToken, 'POST', { text, targetLang });

export const requestCoHostLine = (
  authToken: string,
  context: Record<string, unknown>,
  prompt: string,
  persona: string,
): Promise<{ ok: boolean; line: string; reason?: string }> =>
  request('/api/ai/cohost/line', authToken, 'POST', { context, prompt, persona });

export const requestAnchorSegment = (
  authToken: string,
  context: Record<string, unknown>,
  prompt: string,
  persona: string,
): Promise<{ ok: boolean; script: string; reason?: string }> =>
  request('/api/ai/anchor/segment', authToken, 'POST', { context, prompt, persona });

// ── Anam avatar sessions ────────────────────────────────────────────────────
// The Anam key stays server-side; this returns a short-lived session token
// plus the signalling details the studio needs to attach the avatar feed.

export interface AnamSessionPayload {
  sessionToken: string;
  roomUrl?: string;
  signalingUrl?: string | null;
  sessionId: string;
  studioPersonaId: string;
  anamPersonaId: string;
  engineHost?: string | null;
  engineProtocol?: string | null;
  signalingEndpoint?: string | null;
  clientConfig?: Record<string, unknown> | null;
  iceServers?: unknown;
  createdAt: string;
}

export interface AnamStatusPayload {
  configured: boolean;
  baseUrl: string;
  personas: { studioPersonaId: string; anamPersonaId: string | null }[];
}

export const requestAnamStatus = (authToken: string): Promise<AnamStatusPayload> =>
  fetch(`${buildBaseUrl()}/api/avatar/anam/status`, { headers: jsonHeaders(authToken) }).then(
    (r) => {
      if (!r.ok) throw new Error(`Anam status error (${r.status})`);
      return r.json() as Promise<AnamStatusPayload>;
    },
  );

export const requestAnamSession = (
  authToken: string,
  personaId: string,
): Promise<AnamSessionPayload> =>
  request('/api/avatar/anam/session', authToken, 'POST', { personaId });
