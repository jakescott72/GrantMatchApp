import { GoogleGenAI, type GenerateContentConfig, type GenerateContentResponse } from '@google/genai';

export const PRIMARY_GEMINI_MODEL = 'gemini-4-hydrogen';
export const FALLBACK_GEMINI_MODEL = 'gemini-3.1-flash-lite';

let cachedClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error(
      'GEMINI_API_KEY is not configured. Please check the API key in Settings > Secrets.'
    );
    (err as Error & { statusCode?: number }).statusCode = 503;
    throw err;
  }

  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }

  return cachedClient;
}

function getErrorStatus(err: unknown): number | undefined {
  return (
    (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode
  );
}

function isTransientOverload(err: unknown): boolean {
  const status = getErrorStatus(err);
  const msg = err instanceof Error ? err.message : String(err);
  return (
    status === 503 ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('overloaded')
  );
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 2
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const status = getErrorStatus(err);

      // Do not retry non-429 4xx errors (invalid key, bad request, permission denied)
      if (status && status >= 400 && status < 500 && status !== 429) {
        throw err;
      }

      if (attempt < maxAttempts) {
        const delayMs = 450 * Math.pow(2, attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

/**
 * Calls Gemini with primary model (gemini-4-hydrogen) and gracefully switches
 * to gemini-3.1-flash-lite only if the primary model experiences a transient 503 capacity spike.
 */
export async function generateStructuredContent(params: {
  contents: string;
  config: GenerateContentConfig;
}): Promise<GenerateContentResponse> {
  const ai = getGeminiClient();

  try {
    return await withRetry(
      () =>
        ai.models.generateContent({
          model: PRIMARY_GEMINI_MODEL,
          contents: params.contents,
          config: params.config,
        }),
      2
    );
  } catch (err) {
    if (isTransientOverload(err)) {
      return await withRetry(
        () =>
          ai.models.generateContent({
            model: FALLBACK_GEMINI_MODEL,
            contents: params.contents,
            config: params.config,
          }),
        2
      );
    }
    throw err;
  }
}

export function formatGeminiError(err: unknown): {
  status: number;
  message: string;
} {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const status = getErrorStatus(err) ?? 500;

  if (
    status === 403 ||
    rawMessage.includes('PERMISSION_DENIED') ||
    rawMessage.includes('API_KEY_INVALID') ||
    rawMessage.includes('GEMINI_API_KEY is not configured')
  ) {
    return {
      status: status === 503 ? 503 : 403,
      message:
        'Gemini API authentication failed. Please check your API key in Settings > Secrets.',
    };
  }

  if (status === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message:
        'Gemini API rate limit reached. Please wait a moment and try again, or review your quota in Settings > Secrets.',
    };
  }

  if (isTransientOverload(err)) {
    return {
      status: 503,
      message:
        'The Gemini model is temporarily experiencing high demand. Please retry in a few seconds.',
    };
  }

  // Extract clean inner message if SDK returned JSON error string
  let cleanMessage = rawMessage;
  try {
    const parsed = JSON.parse(rawMessage) as { error?: { message?: string } };
    if (parsed?.error?.message) {
      cleanMessage = parsed.error.message;
    }
  } catch {
    // keep rawMessage
  }

  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: `AI request failed: ${cleanMessage}`,
  };
}
