// src/services/llmClient.js
// Browser-only BYOK LLM client with optional pre-send PII redaction and non-blocking error typing.
// API keys are expected strictly from session/in-memory state (never persisted in localStorage or Drive).

import { redactResumeForLlm } from '../lib/redactResume.js';

export const BYOK_PROVIDERS = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    defaultModel: 'deepseek-flash',
    endpoint: 'https://api.deepseek.com/chat/completions',
    requiresBaseUrl: false,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    requiresBaseUrl: false,
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    defaultModel: 'claude-haiku-4-5',
    endpoint: 'https://api.anthropic.com/v1/messages',
    requiresBaseUrl: false,
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    defaultModel: 'gemini-2.5-flash',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta',
    requiresBaseUrl: false,
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    defaultModel: '',
    endpoint: '',
    requiresBaseUrl: true,
  },
];

// Keep this in sync with vite.config.js CSP connect-src allowlist for preset providers.
export const BYOK_PRESET_CONNECT_ORIGINS = [
  'https://api.deepseek.com',
  'https://api.openai.com',
  'https://api.anthropic.com',
  'https://generativelanguage.googleapis.com',
];

export class LlmError extends Error {
  constructor(code, userMessage, { retryable = false, provider = '', status = 0 } = {}) {
    super(userMessage);
    this.name = 'LlmError';
    this.code = code;
    // 'MISSING_PROVIDER' | 'MISSING_KEY' | 'MISSING_BASE_URL' | 'INSECURE_URL' | 'INVALID_KEY'
    // | 'QUOTA_EXHAUSTED' | 'RATE_LIMITED' | 'CORS_OR_NETWORK' | 'PROVIDER_ERROR' | 'ABORTED' | 'PARSE_ERROR'
    this.userMessage = userMessage;
    this.retryable = retryable;
    this.provider = provider;
    this.status = status;
  }
}

export function getProviderMeta(providerId) {
  if (!providerId) return null;
  return BYOK_PROVIDERS.find((p) => p.id === providerId) || null;
}

export function classifyLlmFailure(provider, status, rawText = '', isNetworkError = false) {
  const lower = String(rawText || '').toLowerCase();
  const name = getProviderMeta(provider)?.label || provider || 'the LLM provider';

  if (isNetworkError) {
    return new LlmError(
      'CORS_OR_NETWORK',
      `Could not reach ${name} from the browser (possible CORS block, offline state, privacy blocker, or app security policy).`,
      { retryable: true, provider, status }
    );
  }
  if (status === 401 || lower.includes('invalid api key') || lower.includes('authentication')) {
    return new LlmError(
      'INVALID_KEY',
      `${name} rejected the API key. Check the key and try again.`,
      { retryable: false, provider, status }
    );
  }
  if (
    status === 402 ||
    lower.includes('insufficient_quota') ||
    lower.includes('insufficient balance') ||
    lower.includes('quota')
  ) {
    return new LlmError(
      'QUOTA_EXHAUSTED',
      `${name} credits or tokens are exhausted. Top up billing or switch providers/models.`,
      { retryable: false, provider, status }
    );
  }
  if (status === 429 || lower.includes('rate limit')) {
    return new LlmError(
      'RATE_LIMITED',
      `${name} rate limit hit. Wait a moment and retry, or use local ATS scoring.`,
      { retryable: true, provider, status }
    );
  }
  return new LlmError(
    'PROVIDER_ERROR',
    `${name} returned an error (${status || 'unknown'}). Local app data remains unaffected.`,
    { retryable: true, provider, status }
  );
}

function normalizeCustomEndpoint(baseUrl = '') {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!clean) return '';

  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new LlmError(
      'MISSING_BASE_URL',
      'Enter a valid URL (for example, https://openrouter.ai/api/v1).',
      { retryable: false, provider: 'custom' }
    );
  }

  const isLocalhost =
    parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalhost)) {
    throw new LlmError(
      'INSECURE_URL',
      'Custom endpoint must use https:// (http:// is only allowed for localhost or 127.0.0.1).',
      { retryable: false, provider: 'custom' }
    );
  }

  if (clean.endsWith('/chat/completions')) return clean;
  return `${clean}/chat/completions`;
}

function clampScore(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function extractTextFromProviderJson(provider, data) {
  if (!data || typeof data !== 'object') return '';
  if (provider === 'anthropic') {
    const blocks = Array.isArray(data.content) ? data.content : [];
    return blocks
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text || '')
      .join('\n')
      .trim();
  }
  if (provider === 'gemini') {
    const parts = data.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return '';
    return parts
      .map((p) => p?.text || '')
      .join('\n')
      .trim();
  }
  // deepseek, openai, custom (OpenAI-compatible)
  return String(data.choices?.[0]?.message?.content || '').trim();
}

function parseScoreJson(text = '') {
  const trimmed = String(text || '').trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  const braceStart = candidate.indexOf('{');
  const braceEnd = candidate.lastIndexOf('}');
  const jsonSlice =
    braceStart !== -1 && braceEnd > braceStart
      ? candidate.slice(braceStart, braceEnd + 1)
      : candidate;

  try {
    const parsed = JSON.parse(jsonSlice);
    return {
      score: clampScore(parsed.score),
      skillsScore: clampScore(parsed.skillsScore),
      requirementScore: clampScore(parsed.requirementScore),
      titleScore: clampScore(parsed.titleScore),
      experienceScore: clampScore(parsed.experienceScore),
      readabilityScore: clampScore(parsed.readabilityScore),
      experienceNote: typeof parsed.experienceNote === 'string' ? parsed.experienceNote.trim().slice(0, 240) : '',
      missingKeywords: Array.isArray(parsed.missingKeywords)
        ? parsed.missingKeywords.map(String).slice(0, 20)
        : [],
      matchedKeywords: Array.isArray(parsed.matchedKeywords)
        ? parsed.matchedKeywords.map(String).slice(0, 20)
        : [],
      weakRequirements: Array.isArray(parsed.weakRequirements)
        ? parsed.weakRequirements.map(String).slice(0, 12)
        : [],
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
    };
  } catch {
    return {
      score: null,
      skillsScore: null,
      requirementScore: null,
      titleScore: null,
      experienceScore: null,
      readabilityScore: null,
      experienceNote: '',
      missingKeywords: [],
      matchedKeywords: [],
      weakRequirements: [],
      summary: trimmed.slice(0, 600),
    };
  }
}

/**
 * Preview redaction counts before triggering an outbound LLM call.
 * Always returns a non-empty summary even when 0 identifiers are found.
 */
export function previewResumeRedaction(resumeText = '', redact = true) {
  if (!redact) {
    return {
      text: String(resumeText || ''),
      counts: { emails: 0, phones: 0, links: 0 },
      summary: 'PII redaction is disabled in Settings.',
    };
  }
  const result = redactResumeForLlm(resumeText || '');
  const summary =
    result && typeof result.summary === 'string' && result.summary.trim()
      ? result.summary.trim()
      : 'No emails, phone numbers, or links detected in resume text.';
  return {
    text: result?.text ?? String(resumeText || ''),
    counts: result?.counts ?? { emails: 0, phones: 0, links: 0 },
    summary,
  };
}

/**
 * Scores a single resume against a single job description using a BYOK LLM.
 * Scrubs emails, phone numbers, and links before sending when redact is true.
 * Returns sub-scores matching AtsScoreCard so local and LLM cards align visually.
 */
export async function scoreResumeWithByok({
  config,
  resumeText,
  jobDescription,
  jobTitle = '',
  redact = true,
  signal,
  onBeforeSend,
  timeoutMs = 30000,
}) {
  const { provider = '', apiKey = '', model = '', baseUrl = '' } = config || {};
  const meta = getProviderMeta(provider);

  if (!provider || !meta) {
    throw new LlmError('MISSING_PROVIDER', 'Select an LLM provider in Settings to run LLM ATS Check.', {
      retryable: false,
      provider,
    });
  }

  if (!apiKey.trim()) {
    throw new LlmError('MISSING_KEY', 'Enter a BYOK API key for this session to run LLM ATS Check.', {
      retryable: false,
      provider,
    });
  }

  if (meta.requiresBaseUrl && !baseUrl.trim()) {
    throw new LlmError(
      'MISSING_BASE_URL',
      'Enter an OpenAI-compatible base URL (for example, https://openrouter.ai/api/v1).',
      { retryable: false, provider }
    );
  }

  const resolvedCustomUrl =
    provider === 'custom' ? normalizeCustomEndpoint(baseUrl) : '';

  const redaction = previewResumeRedaction(resumeText || '', redact);
  const resolvedModel = model.trim() || meta.defaultModel;

  onBeforeSend?.({
    provider,
    providerLabel: meta.label,
    model: resolvedModel,
    redaction,
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  const prompt = [
    'You are an ATS resume reviewer. Compare the resume against the job description, including explicit years of experience, location/work-authorization requirements, and concrete skill/requirement matches.',
    'Return ONLY compact JSON matching this exact shape (all scores 0-100 integers):',
    '{"score": number, "skillsScore": number, "requirementScore": number, "titleScore": number, "experienceScore": number, "readabilityScore": number, "experienceNote": string, "matchedKeywords": string[], "missingKeywords": string[], "weakRequirements": string[], "summary": string}',
    jobTitle ? `TARGET ROLE: ${jobTitle.trim()}` : '',
    `JOB DESCRIPTION:\n${String(jobDescription || '').slice(0, 6000)}`,
    `${redact ? 'REDACTED RESUME' : 'RESUME'}:\n${redaction.text.slice(0, 8000)}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  try {
    let res;
    if (provider === 'deepseek' || provider === 'openai' || provider === 'custom') {
      const url = provider === 'custom' ? resolvedCustomUrl : meta.endpoint;

      res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`,
        },
        body: JSON.stringify({
          model: resolvedModel,
          temperature: 0.2,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
    } else if (provider === 'anthropic') {
      res = await fetch(meta.endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey.trim(),
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model: resolvedModel,
          max_tokens: 900,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
    } else if (provider === 'gemini') {
      const encodedModel = encodeURIComponent(resolvedModel || 'gemini-2.5-flash');
      res = await fetch(`${meta.endpoint}/models/${encodedModel}:generateContent`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey.trim(),
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
        }),
      });
    } else {
      throw new LlmError('PROVIDER_ERROR', `Unsupported provider: ${provider}`, { provider });
    }

    const bodyText = await res.text();
    if (!res.ok) {
      throw classifyLlmFailure(provider, res.status, bodyText, false);
    }

    let data = null;
    try {
      data = JSON.parse(bodyText);
    } catch {
      throw new LlmError(
        'PARSE_ERROR',
        `${meta.label} returned an unreadable response. Local app data remains unaffected.`,
        { retryable: true, provider, status: res.status }
      );
    }

    const assistantText = extractTextFromProviderJson(provider, data);
    const parsed = parseScoreJson(assistantText);

    return {
      provider,
      providerLabel: meta.label,
      model: resolvedModel,
      redaction,
      ...parsed,
      rawText: assistantText,
    };
  } catch (err) {
    if (err instanceof LlmError) throw err;
    if (err?.name === 'AbortError') {
      throw new LlmError('ABORTED', 'LLM request timed out or was cancelled.', {
        retryable: true,
        provider,
      });
    }
    throw classifyLlmFailure(provider, 0, err?.message || '', true);
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onAbort);
  }
}