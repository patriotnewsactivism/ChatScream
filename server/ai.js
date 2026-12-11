/**
 * AI service — OpenRouter is the brain, with DeepSeek and Gemini as fallbacks.
 *
 * OpenRouter (https://openrouter.ai) is the single brain for every
 * model-backed studio feature: AI Producer suggestions, AI Co-Host lines,
 * AI Anchor segments, translation, moderation and content analysis. One
 * OpenAI-compatible endpoint, so provider/model changes are a config
 * change rather than a code change.
 *
 * Env vars:
 *   OPENROUTER_API_KEY   — OpenRouter key (PRIMARY; the studio brain)
 *   OPENROUTER_MODEL     — primary model slug (default: a free model)
 *   OPENROUTER_MODEL_2   — second model tried if the first is unavailable
 *   OPENROUTER_BASE_URL  — override the API base (default: openrouter.ai/api/v1)
 *   OPENROUTER_APP_TITLE / OPENROUTER_APP_URL — attribution headers
 *   DEEPSEEK_API_KEY     — fallback 1
 *   GEMINI_API_KEY       — fallback 2
 *   GEMINI_MODEL         — override Gemini model (default: gemini-2.5-flash)
 *
 * Keys are server-side only. Nothing here is ever exposed to the client;
 * the browser talks to the /api/ai/* routes on this server.
 */

import { GoogleGenAI, Type } from '@google/genai';

const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-v4-flash';
const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

// OpenRouter is the primary brain. Default to a genuinely free model so the
// studio works out of the box; OPENROUTER_MODEL overrides it with any slug.
const OPENROUTER_BASE_URL =
  String(process.env.OPENROUTER_BASE_URL || '').trim() || 'https://openrouter.ai/api/v1';

/**
 * A real OpenRouter key always starts with `sk-or-`. Deployments have
 * been observed where `OPENROUTER_API_KEY` actually holds a model slug
 * (someone pasted the model name into the key slot), which produced a
 * confusing 401 "Missing Authentication header". So: pick the first env
 * value that LOOKS like a key, and if the plain variable turns out to be
 * a model slug, honour it as a model override instead of ignoring it.
 */
const OPENROUTER_KEY_ENV_ORDER = [
  'OPENROUTER_API_KEY',
  'OPENROUTER_API_KEY_2',
  'OPENROUTER_API_KEY_3',
  'OPENROUTER_API_KEY_4',
  'OPENROUTER_API_KEY_5',
  'OPENROUTER_API_KEY_6',
  'OPENROUTER_API_KEY_7',
  'OPENROUTER_FREE_API_KEY',
  'OPENROUTER_FREE_API_KEY_2',
];

const isOpenRouterKey = (value) => String(value || '').trim().startsWith('sk-or-');

/** Every env value that looks like a real OpenRouter key, in preference order. */
const getOpenRouterKeys = () => {
  const keys = [];
  for (const name of OPENROUTER_KEY_ENV_ORDER) {
    const value = String(process.env[name] || '').trim();
    if (isOpenRouterKey(value) && !keys.includes(value)) keys.push(value);
  }
  return keys;
};

const getOpenRouterKey = () => getOpenRouterKeys()[0] || '';

/** The model slug someone may have parked in OPENROUTER_API_KEY by mistake. */
const modelFromKeySlot = () => {
  const value = String(process.env.OPENROUTER_API_KEY || '').trim();
  if (!value || isOpenRouterKey(value)) return '';
  return value.includes('/') || value.includes(':') ? value : '';
};

// Verified free models on the studio's OpenRouter account (real completion +
// JSON-mode test). Super-VL is the quality default; Lightning is the fast
// fallback for a live room. Override either with env.
const OPENROUTER_MODEL =
  String(process.env.OPENROUTER_MODEL || '').trim() ||
  modelFromKeySlot() ||
  'nvidia/nemotron-3.5-super-vl:free';
const OPENROUTER_MODEL_2 =
  String(process.env.OPENROUTER_MODEL_2 || '').trim() || 'nvidia/nemotron-3.5-lightning:free';
const OPENROUTER_REASONING = /^(1|true|on|yes)$/i.test(String(process.env.OPENROUTER_REASONING || '').trim());
const OPENROUTER_APP_TITLE = String(process.env.OPENROUTER_APP_TITLE || 'ChatScream').trim();
const OPENROUTER_APP_URL = String(process.env.OPENROUTER_APP_URL || '').trim();

// ── Client factories ───────────────────────────────────────────────────────────

const getDeepSeekKey = () => String(process.env.DEEPSEEK_API_KEY || '').trim();
const getGeminiKey  = () => String(process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY || '').trim();

const hasOpenRouter = () => getOpenRouterKey().length > 10;
const hasDeepSeek = () => getDeepSeekKey().length > 10;
const hasGemini   = () => getGeminiKey().length > 10;

/** Which brain the studio is currently using. Safe to expose to the client
 * (provider names and model slugs only — never a key). */
export const getBrainInfo = () => ({
  primary: hasOpenRouter() ? 'openrouter' : hasDeepSeek() ? 'deepseek' : hasGemini() ? 'gemini' : 'none',
  openrouter: {
    configured: hasOpenRouter(),
    model: OPENROUTER_MODEL,
    fallbackModel: OPENROUTER_MODEL_2,
  },
  deepseek: { configured: hasDeepSeek(), model: DEEPSEEK_MODEL },
  gemini: { configured: hasGemini(), model: GEMINI_MODEL },
});

const createGeminiClient = () => {
  const apiKey = getGeminiKey();
  if (!apiKey) return null;
  return new GoogleGenAI({ apiKey });
};

// ── DeepSeek fetch helper (OpenAI-compatible) ─────────────────────────────────

const deepSeekChat = async (messages, { temperature = 0.7, jsonMode = false } = {}) => {
  const key = getDeepSeekKey();
  if (!key) throw new Error('DEEPSEEK_API_KEY not set');

  const body = {
    model: DEEPSEEK_MODEL,
    messages,
    temperature,
    max_tokens: 4096,
    ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };

  const res = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`DeepSeek API error ${res.status}: ${err}`);
  }

  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
};

// ── OpenRouter fetch helper (OpenAI-compatible, PRIMARY brain) ────────────────

/**
 * One call to OpenRouter. Tries OPENROUTER_MODEL first, then
 * OPENROUTER_MODEL_2 when the first slug is unavailable (a retired free
 * model is the common case, and it must not take the studio down).
 */
/**
 * One call to OpenRouter.
 *
 * Tries the primary model then the fallback model, and inside each model
 * rotates through every usable key. A retired free slug and a dead key
 * are both ordinary, recoverable conditions here: a key that returns
 * 401/403 is skipped for the rest of the process lifetime, and a slug the
 * account cannot use moves on to the next model. Only when every
 * (model, key) pair has failed does the call throw, and the caller then
 * falls through to DeepSeek/Gemini.
 */
const deadOpenRouterKeys = new Set();
const retriedModels = new Set();

const openRouterChat = async (messages, { temperature = 0.7, jsonMode = false, maxTokens = 4096 } = {}) => {
  const keys = getOpenRouterKeys().filter((key) => !deadOpenRouterKeys.has(key));
  if (!keys.length) throw new Error('OPENROUTER_API_KEY not set (no usable sk-or- value found)');

  const headersFor = (key) => {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      'X-Title': OPENROUTER_APP_TITLE,
    };
    if (OPENROUTER_APP_URL) headers['HTTP-Referer'] = OPENROUTER_APP_URL;
    return headers;
  };

  const models = [OPENROUTER_MODEL, OPENROUTER_MODEL_2].filter(Boolean);
  let lastError = null;

  for (const model of models) {
    for (const key of keys) {
      // Studio calls run with reasoning OFF by default: on air, latency and
      // token budget matter more than a chain of thought, and a reasoning
      // model given a small max_tokens will spend the whole budget thinking
      // and return empty content. OPENROUTER_REASONING=on restores it.
      const body = {
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        ...(OPENROUTER_REASONING ? {} : { reasoning: { enabled: false } }),
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      };

      let res;
      try {
        res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
          method: 'POST',
          headers: headersFor(key),
          body: JSON.stringify(body),
        });
      } catch (err) {
        lastError = new Error(`OpenRouter network error (${model}): ${err.message}`);
        continue;
      }

      if (res.status === 401 || res.status === 403) {
        // Dead account / revoked key — retire it and try the next key.
        deadOpenRouterKeys.add(key);
        const err = await res.text().catch(() => '');
        lastError = new Error(`OpenRouter auth failed (${model}): ${err.slice(0, 200)}`);
        continue;
      }

      if (res.status === 429) {
        // Free models share an upstream provider pool and get burst-limited.
        // One short retry usually clears it; then move to the fallback model.
        const err = await res.text().catch(() => '');
        lastError = new Error(`OpenRouter rate limited (${model}): ${err.slice(0, 200)}`);
        if (!retriedModels.has(model)) {
          retriedModels.add(model);
          await new Promise((resolve) => setTimeout(resolve, 700));
          continue;
        }
        break;
      }

      if (res.status === 400 && !OPENROUTER_REASONING && /reasoning/i.test(await res.clone().text().catch(() => ''))) {
        // This model refuses reasoning suppression — retry it once as-is.
        try {
          res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
            method: 'POST',
            headers: headersFor(key),
            body: JSON.stringify({ ...body, reasoning: undefined }),
          });
        } catch (err) {
          lastError = new Error(`OpenRouter network error (${model}): ${err.message}`);
          continue;
        }
      }

      if (!res.ok) {
        const err = await res.text().catch(() => '');
        lastError = new Error(`OpenRouter API error ${res.status} (${model}): ${err.slice(0, 300)}`);
        break; // model-level problem: move to the next model, keep the key
      }

      const data = await res.json().catch(() => null);
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content === 'string' && content.trim()) return content;
      lastError = new Error(`OpenRouter returned an empty completion (${model})`);
      break;
    }
  }

  throw lastError || new Error('OpenRouter is not configured.');
};

// Fallbacks whose credentials have proved invalid are retired at runtime so a
// dead key costs one failed attempt, not one on every single request.
const deadFallbacks = new Set();

const isAuthFailure = (err) => {
  const msg = String(err?.message || err || '');
  return /\b(401|403)\b/.test(msg) || /invalid|unauthorized|authentication|UNAUTHENTICATED|ACCOUNT_STATE_INVALID/i.test(msg);
};

// ── Generic text generation (OpenRouter → DeepSeek → Gemini) ──────────────────

const generateText = async (prompt, opts = {}) => {
  if (hasOpenRouter()) {
    try {
      return await openRouterChat([{ role: 'user', content: prompt }], opts);
    } catch (err) {
      console.warn('[AI] OpenRouter failed, falling back to DeepSeek:', err.message);
    }
  }
  if (hasDeepSeek() && !deadFallbacks.has('deepseek')) {
    try {
      return await deepSeekChat([{ role: 'user', content: prompt }], opts);
    } catch (err) {
      if (isAuthFailure(err)) deadFallbacks.add('deepseek');
      console.warn('[AI] DeepSeek failed, falling back to Gemini:', err.message);
    }
  }
  if (hasGemini() && !deadFallbacks.has('gemini')) {
    try {
      const client = createGeminiClient();
      const response = await client.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
      });
      return response?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } catch (err) {
      if (isAuthFailure(err)) deadFallbacks.add('gemini');
      throw err;
    }
  }
  throw new Error('No AI provider configured. Set OPENROUTER_API_KEY (or DEEPSEEK_API_KEY / GEMINI_API_KEY).');
};

// ── JSON parsing helper ───────────────────────────────────────────────────────

/**
 * Models occasionally wrap JSON in a markdown fence or add a sentence
 * before it. Parse the object out of the reply rather than throwing.
 */
const parseJsonLoose = (text) => {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through
  }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      // fall through
    }
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      // fall through
    }
  }
  return null;
};

// ── JSON generation helper ────────────────────────────────────────────────────

const generateJson = async (schema, prompt) => {
  // OpenRouter (the brain) first, in JSON mode.
  if (hasOpenRouter()) {
    try {
      const systemPrompt = `You are a JSON-only assistant. Respond ONLY with valid JSON matching this schema: ${JSON.stringify(schema)}. No markdown, no explanation.`;
      const text = await openRouterChat(
        [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
        { temperature: 0.4, jsonMode: true },
      );
      return parseJsonLoose(text);
    } catch (err) {
      console.warn('[AI] OpenRouter JSON failed, falling back to DeepSeek:', err.message);
    }
  }
  // Try DeepSeek JSON mode next
  if (hasDeepSeek() && !deadFallbacks.has('deepseek')) {
    try {
      const systemPrompt = `You are a JSON-only assistant. Respond ONLY with valid JSON matching this schema: ${JSON.stringify(schema)}. No markdown, no explanation.`;
      const text = await deepSeekChat(
        [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }],
        { temperature: 0.4, jsonMode: true },
      );
      return JSON.parse(text);
    } catch (err) {
      if (isAuthFailure(err)) deadFallbacks.add('deepseek');
      console.warn('[AI] DeepSeek JSON failed, falling back to Gemini:', err.message);
    }
  }
  // Gemini fallback
  if (hasGemini() && !deadFallbacks.has('gemini')) {
    const client = createGeminiClient();
    const response = await client.models.generateContent({
      model: GEMINI_MODEL,
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: schema,
        temperature: 0.4,
      },
    });
    const text = (response.text || '').trim();
    return text ? JSON.parse(text) : null;
  }
  return null;
};

// ── Utility helpers ───────────────────────────────────────────────────────────

const normalizeText = (value, fallback = '') => {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
};

const dedupe = (items, limit) => {
  const seen = new Set();
  return items.filter((item) => {
    const normalized = normalizeText(item).toLowerCase();
    if (!normalized || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  }).slice(0, limit);
};

const STOP_WORDS = new Set([
  'the','and','for','that','with','this','from','have','your','about','just','into','been','they','them','their','there','what','when','where','will','would','could','should','here','also','than','then','were','because','while','after','before','over','under','more','some','such','only','very','much','many','like','really','still','getting','using','used','into','onto','across','between','without','within','case','stream','chat','title','topic'
]);

export const extractTopics = (messages, fallbackTopic = '') => {
  const counts = new Map();
  const seed = normalizeText(fallbackTopic).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  [...messages.flatMap((m) => normalizeText(m).toLowerCase().split(/[^\p{L}\p{N}]+/u)), ...seed]
    .filter((w) => w.length > 3 && !STOP_WORDS.has(w))
    .forEach((w) => counts.set(w, (counts.get(w) || 0) + 1));
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).map(([w]) => w);
};

const scoreSentiment = (messages) => {
  const pos = ['great','love','helpful','amazing','good','thanks','awesome','excellent'];
  const neg = ['bad','hate','broken','confusing','slow','terrible','angry','awful'];
  let score = 0;
  for (const m of messages) {
    const l = normalizeText(m).toLowerCase();
    pos.forEach((w) => { if (l.includes(w)) score += 1; });
    neg.forEach((w) => { if (l.includes(w)) score -= 1; });
  }
  if (score >= 2) return 'positive';
  if (score <= -2) return 'negative';
  return 'neutral';
};

// ── Fallback builders (no AI needed) ─────────────────────────────────────────

export const buildFallbackMetadata = (topic) => ({
  title: normalizeText(topic, 'New Live Stream').slice(0, 90),
  description: `Join the live stream for focused coverage of ${normalizeText(topic, "today's topic")}.`.slice(0, 220),
});

export const buildFallbackViralPackage = (topic, platforms = []) => {
  const t = normalizeText(topic, 'Live update');
  const tag = `#${t.replace(/[^\p{L}\p{N}]+/gu, '') || 'LiveUpdate'}`;
  const hint = platforms.length ? `Optimized for ${platforms.join(', ')}` : 'Optimized for multistream';
  return {
    titles: dedupe([`${t}: what matters most today`, `${t} explained live`, `Live breakdown: ${t}`], 3),
    descriptions: dedupe([`${hint}. Join the live breakdown on ${t}.`, `Live now: context and receipts on ${t}.`], 2),
    hashtags: dedupe([tag, '#Live', '#Analysis', '#BreakingDownTheFacts', '#Community'], 12),
    tags: dedupe([t, 'live analysis', 'commentary', 'community q&a', 'breaking news'], 15),
  };
};

export const buildFallbackModeration = (message) => {
  const lower = normalizeText(message).toLowerCase();
  const blocked = [/(kill|murder|shoot)\s+(you|them|him|her)/, /buy followers/, /free money/];
  return {
    isAppropriate: !blocked.find((p) => p.test(lower)),
    reason: blocked.find((p) => p.test(lower)) ? 'Message appears unsafe or spammy.' : null,
  };
};

export const buildFallbackChatResponse = (viewerMessage, streamContext, previousMessages = []) => {
  const ctx = normalizeText(streamContext, 'the current topic');
  const last = normalizeText(previousMessages.at(-1));
  return {
    message: [`Thanks for the question about ${ctx}.`, last ? `Building on chat: ${last}.` : '', `Short answer: ${normalizeText(viewerMessage, 'that point')} matters in context.`].filter(Boolean).join(' '),
    suggestions: ['Ask for the source document', 'Request a short timeline recap', 'Drop your biggest follow-up question'],
  };
};

export const buildFallbackContentAnalysis = (recentChat, streamTitle, streamTopic = '') => {
  const messages = recentChat.map((m) => normalizeText(m)).filter(Boolean);
  const topics = extractTopics(messages, `${streamTitle} ${streamTopic}`);
  const sentiment = scoreSentiment(messages);
  const qCount = messages.filter((m) => m.includes('?')).length;
  const warnings = [];
  if (messages.length < 3) warnings.push('Not enough recent chat volume for a confident read.');
  if (qCount >= Math.ceil(Math.max(messages.length, 1) / 2)) warnings.push('Audience is asking many questions; answer them before introducing a new topic.');
  const mood = sentiment === 'positive' ? 'Engaged and receptive' : sentiment === 'negative' ? 'Skeptical or frustrated' : 'Curious and waiting for more context';
  return { sentiment, topics, engagementSuggestions: dedupe([qCount > 0 ? 'Answer the strongest audience question on-screen next.' : '', topics[0] ? `Give a 30-second recap focused on ${topics[0]}.` : 'Offer a short recap before moving on.', 'Summarize the evidence, then invite one concrete follow-up from chat.'], 3), warnings, audienceMood: mood };
};

// ── Exported AI functions ─────────────────────────────────────────────────────

export const generateStreamMetadataWithAi = async (topic) => {
  const fallback = buildFallbackMetadata(topic);
  const schema = { type: Type.OBJECT, properties: { title: { type: Type.STRING }, description: { type: Type.STRING } }, required: ['title', 'description'] };
  try {
    const result = await generateJson(schema, `Generate a compelling livestream title (max 90 chars) and description (max 220 chars) for: ${normalizeText(topic)}. Be accurate, not hypey.`);
    return { title: normalizeText(result?.title, fallback.title).slice(0, 90), description: normalizeText(result?.description, fallback.description).slice(0, 220) };
  } catch { return fallback; }
};

export const generateViralPackageWithAi = async (topic, platforms = []) => {
  const fallback = buildFallbackViralPackage(topic, platforms);
  const schema = { type: Type.OBJECT, properties: { titles: { type: Type.ARRAY, items: { type: Type.STRING } }, descriptions: { type: Type.ARRAY, items: { type: Type.STRING } }, hashtags: { type: Type.ARRAY, items: { type: Type.STRING } }, tags: { type: Type.ARRAY, items: { type: Type.STRING } } }, required: ['titles','descriptions','hashtags','tags'] };
  try {
    const result = await generateJson(schema, `Create social-ready livestream packaging for topic: ${normalizeText(topic)}. Platforms: ${platforms.join(', ') || 'multistream'}. Prioritize clarity over clickbait.`);
    return { titles: dedupe(result?.titles || fallback.titles, 3), descriptions: dedupe(result?.descriptions || fallback.descriptions, 2), hashtags: dedupe(result?.hashtags || fallback.hashtags, 12), tags: dedupe(result?.tags || fallback.tags, 15) };
  } catch { return fallback; }
};

export const moderateMessageWithAi = async (message) => {
  const fallback = buildFallbackModeration(message);
  const schema = { type: Type.OBJECT, properties: { isAppropriate: { type: Type.BOOLEAN }, reason: { type: Type.STRING } }, required: ['isAppropriate', 'reason'] };
  try {
    const result = await generateJson(schema, `Moderate this livestream chat message. Mark unsafe if threats, harassment, hate, CSAM, or spam. Message: ${normalizeText(message)}`);
    return { isAppropriate: Boolean(result?.isAppropriate), reason: normalizeText(result?.reason, fallback.reason) };
  } catch { return fallback; }
};

export const generateChatResponseWithAi = async (viewerMessage, streamContext, previousMessages = []) => {
  const fallback = buildFallbackChatResponse(viewerMessage, streamContext, previousMessages);
  const schema = { type: Type.OBJECT, properties: { message: { type: Type.STRING }, suggestions: { type: Type.ARRAY, items: { type: Type.STRING } } }, required: ['message', 'suggestions'] };
  try {
    const result = await generateJson(schema, `You assist a livestream host. Viewer: ${normalizeText(viewerMessage)}. Context: ${normalizeText(streamContext)}. Recent chat: ${previousMessages.join(' | ')}. Respond in 2-4 sentences, grounded and useful.`);
    return { message: normalizeText(result?.message, fallback.message), suggestions: dedupe(result?.suggestions || fallback.suggestions, 3) };
  } catch { return fallback; }
};

export const analyzeStreamContentWithAi = async (recentChat, streamTitle, streamTopic = '') => {
  const fallback = buildFallbackContentAnalysis(recentChat, streamTitle, streamTopic);
  const schema = { type: Type.OBJECT, properties: { sentiment: { type: Type.STRING }, topics: { type: Type.ARRAY, items: { type: Type.STRING } }, engagementSuggestions: { type: Type.ARRAY, items: { type: Type.STRING } }, warnings: { type: Type.ARRAY, items: { type: Type.STRING } }, audienceMood: { type: Type.STRING } }, required: ['sentiment','topics','engagementSuggestions','warnings','audienceMood'] };
  try {
    const result = await generateJson(schema, `Analyze this livestream audience. Title: ${normalizeText(streamTitle)}. Topic: ${normalizeText(streamTopic)}. Chat: ${recentChat.map((m) => normalizeText(m)).filter(Boolean).join(' | ')}. Give a producer-oriented assessment.`);
    const sentiment = ['positive','neutral','negative'].includes(result?.sentiment) ? result.sentiment : fallback.sentiment;
    return { sentiment, topics: dedupe(result?.topics || fallback.topics, 6), engagementSuggestions: dedupe(result?.engagementSuggestions || fallback.engagementSuggestions, 3), warnings: dedupe(result?.warnings || fallback.warnings, 3), audienceMood: normalizeText(result?.audienceMood, fallback.audienceMood) };
  } catch { return fallback; }
};

export const generateFreeformContent = async (prompt) => {
  try {
    const content = await generateText(prompt);
    return { content, error: null };
  } catch (err) {
    return { error: err.message, content: null };
  }
};

// ── AI talent: producer, co-host, anchor ─────────────────────────────────────
// The three AI roles the studio enables. All three go through the same
// OpenRouter-first brain, so there is one bill, one model config and one
// failure path. Every function degrades to a safe local fallback instead
// of throwing, so a brain outage never takes the studio off air.

/**
 * AI Producer — model-backed production suggestions for one capability.
 * Returns [] rather than throwing when the brain is unavailable: the
 * heuristic detectors keep working regardless.
 */
export const suggestProducerActions = async ({ capability, context = {}, prompt = '' } = {}) => {
  const capabilityLabel = normalizeText(capability, 'director');
  const ask =
    normalizeText(prompt) ||
    `Suggest the next best production action for the "${capabilityLabel}" capability.`;
  const schema = {
    type: Type.OBJECT,
    properties: {
      suggestions: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            detail: { type: Type.STRING },
            confidence: { type: Type.NUMBER },
            actionId: { type: Type.STRING },
          },
          required: ['title', 'detail', 'confidence'],
        },
      },
    },
    required: ['suggestions'],
  };
  try {
    const result = await generateJson(
      schema,
      `${ask}\n\nLive studio state (JSON): ${JSON.stringify(context).slice(0, 4000)}\n\n` +
        'Return at most 3 concrete, immediately actionable suggestions for a live broadcast. ' +
        'Be specific and calm; never invent facts about the show.',
    );
    const raw = Array.isArray(result?.suggestions) ? result.suggestions : [];
    return raw
      .map((item) => ({
        title: normalizeText(item?.title).slice(0, 120),
        detail: normalizeText(item?.detail).slice(0, 600),
        confidence:
          typeof item?.confidence === 'number' && Number.isFinite(item.confidence)
            ? Math.min(1, Math.max(0, item.confidence))
            : 0.5,
        actionId: normalizeText(item?.actionId) || undefined,
      }))
      .filter((item) => item.title && item.detail)
      .slice(0, 3);
  } catch (err) {
    console.warn('[AI] Producer suggestions unavailable:', err.message);
    return [];
  }
};

/** AI Translator — caption translation for the live caption track. */
export const translateCaption = async (text, targetLang) => {
  const source = normalizeText(text);
  const lang = normalizeText(targetLang, 'Spanish');
  if (!source) return { ok: true, text: '' };
  try {
    const out = await generateText(
      `Translate the following live-broadcast caption into ${lang}. ` +
        'Return ONLY the translated caption, with no quotes, notes or commentary.\n\n' +
        source,
      { temperature: 0.2, maxTokens: 1200 },
    );
    return { ok: true, text: normalizeText(out, source) };
  } catch (err) {
    return { ok: false, text: source, reason: err.message };
  }
};

/**
 * AI Co-Host — one spoken line in the co-host's own voice. Short by
 * design: this is read aloud on air, so it must be sayable in one breath.
 */
export const generateCoHostLine = async ({ context = {}, prompt = '', persona = 'co-host' } = {}) => {
  const ask =
    normalizeText(prompt) ||
    'Write the next short thing the co-host should say out loud on air.';
  try {
    const out = await generateText(
      `You are the ${normalizeText(persona, 'co-host')} on a live broadcast. ${ask}\n\n` +
        `Live context (JSON): ${JSON.stringify(context).slice(0, 3000)}\n\n` +
        'Reply with ONE or TWO spoken sentences only. Conversational, no stage directions, ' +
        'no quotation marks, no emoji. Never invent facts, names, figures, dates or outcomes; ' +
        'if the context is thin, say something true and general instead.',
      { temperature: 0.7, maxTokens: 600 },
    );
    return { ok: true, line: normalizeText(out) };
  } catch (err) {
    return { ok: false, line: '', reason: err.message };
  }
};

/**
 * AI Anchor — a read-ready script segment for a virtual anchor. Longer
 * than a co-host line because it is fed to the teleprompter.
 */
export const generateAnchorSegment = async ({ context = {}, prompt = '', persona = 'anchor' } = {}) => {
  const ask = normalizeText(prompt) || 'Write the next anchor segment.';
  try {
    const out = await generateText(
      `You write scripts for the ${normalizeText(persona, 'anchor')}, a virtual news anchor. ${ask}\n\n` +
        `Live context (JSON): ${JSON.stringify(context).slice(0, 3000)}\n\n` +
        'Write 3 to 6 sentences of read-ready copy. Plain spoken English, broadcast style, ' +
        'no stage directions, no markdown, no emoji.\n' +
        'ACCURACY RULE: use only facts present in the context. Do not state what a court ' +
        'decided, what a document says, who did what, or any date, name, number or outcome ' +
        'that is not in the context. If the context does not carry enough facts for a full ' +
        'segment, write a short neutral hand-off that says the details are coming and stops. ' +
        'A thin but true segment is correct; a fuller invented one is a defect.',
      { temperature: 0.6, maxTokens: 1200 },
    );
    return { ok: true, script: normalizeText(out) };
  } catch (err) {
    return { ok: false, script: '', reason: err.message };
  }
};
