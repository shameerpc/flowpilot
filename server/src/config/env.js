
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

const REQUIRED_VARIABLES = [
  'MONGO_URI',
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'ACCESS_TOKEN_EXPIRES_IN',
  'REFRESH_TOKEN_EXPIRES_IN',
];

// 1. Validate required environment variables first
const missingVariables = REQUIRED_VARIABLES.filter(
  (name) => !process.env[name] || !process.env[name].trim()
);

if (missingVariables.length > 0) {
  throw new Error(
    `Missing required environment variables: ${missingVariables.join(', ')}. ` +
      'Copy .env.example to .env and fill in the values.'
  );
}

// 2. Validate JWT secrets
const accessSecret = process.env.JWT_ACCESS_SECRET.trim();
const refreshSecret = process.env.JWT_REFRESH_SECRET.trim();

if (Buffer.byteLength(accessSecret, 'utf8') < 32) {
  throw new Error('JWT_ACCESS_SECRET must be at least 32 bytes.');
}

if (Buffer.byteLength(refreshSecret, 'utf8') < 32) {
  throw new Error('JWT_REFRESH_SECRET must be at least 32 bytes.');
}

if (accessSecret === refreshSecret) {
  throw new Error(
    'JWT access and refresh secrets must be different.'
  );
}

// 3. Token duration configuration
const DURATION_UNITS_IN_MS = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

const parseDuration = (rawValue, variableName) => {
  const value = rawValue.trim();
  const match = value.match(/^(\d+)(ms|s|m|h|d)?$/i);

  if (!match || Number(match[1]) <= 0) {
    throw new Error(
      `${variableName} must be a positive duration such as 15m, 7d, or a number of seconds.`
    );
  }

  const amount = Number(match[1]);
  const unit = (match[2] || 's').toLowerCase();

  return {
    // Numeric strings must be numbers for jsonwebtoken.
    jwtExpiresIn: /^\d+$/.test(value) ? Number(value) : value,
    ttlMs: amount * DURATION_UNITS_IN_MS[unit],
  };
};

const accessTokenDuration = parseDuration(
  process.env.ACCESS_TOKEN_EXPIRES_IN,
  'ACCESS_TOKEN_EXPIRES_IN'
);

const refreshTokenDuration = parseDuration(
  process.env.REFRESH_TOKEN_EXPIRES_IN,
  'REFRESH_TOKEN_EXPIRES_IN'
);

// 4. Validate PORT
const port = Number(process.env.PORT || 5000);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

// 5. Environment configuration
const nodeEnv = process.env.NODE_ENV || 'development';
const enableCronJobs =
  nodeEnv !== 'test' &&
  process.env.ENABLE_CRON_JOBS?.trim().toLowerCase() === 'true';

// Strips surrounding whitespace/newlines/BOM and one pair of matching outer quotes.
// Render takes dashboard values literally (e.g. AI_PROVIDER="gemini" would otherwise fail lookup).
const cleanEnvString = (value) => {
  if (typeof value !== 'string') return '';
  let cleaned = value.replace(/^\uFEFF/, '').trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
};

// API keys never contain whitespace; also strip line-wrap spaces/newlines inside pasted keys.
const cleanEnvSecret = (value) => cleanEnvString(value).replace(/\s+/g, '');

const openaiApiKey = cleanEnvSecret(process.env.OPENAI_API_KEY) || null;
const openaiModel = cleanEnvString(process.env.OPENAI_MODEL) || 'gpt-4o-mini';
const openaiBaseUrl = (
  cleanEnvString(process.env.OPENAI_BASE_URL) || 'https://api.openai.com/v1'
).replace(/\/+$/, '');
const rawOpenaiTimeout = Number(process.env.OPENAI_TIMEOUT_MS || 25_000);
const openaiTimeoutMs =
  Number.isInteger(rawOpenaiTimeout) && rawOpenaiTimeout >= 1_000 && rawOpenaiTimeout <= 60_000
    ? rawOpenaiTimeout
    : 25_000;

const AI_PROVIDER_BASE_URLS = Object.freeze({
  openai: openaiBaseUrl,
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
});

const AI_PROVIDER_DEFAULT_MODELS = Object.freeze({
  openai: openaiModel,
  openrouter: 'meta-llama/llama-3.1-8b-instruct:free',
  groq: 'llama-3.3-70b-versatile',
  gemini: 'gemini-3.5-flash-lite',
});

const rawAiProvider = cleanEnvString(process.env.AI_PROVIDER).toLowerCase();
const rawAiBaseUrl = cleanEnvString(process.env.AI_BASE_URL);
const directAiApiKey = cleanEnvSecret(process.env.AI_API_KEY);

let aiProvider;
if (Object.prototype.hasOwnProperty.call(AI_PROVIDER_BASE_URLS, rawAiProvider)) {
  aiProvider = rawAiProvider;
} else if (
  !rawAiProvider &&
  directAiApiKey &&
  /^AIza[0-9A-Za-z_-]{20,}$/.test(directAiApiKey) &&
  !rawAiBaseUrl
) {
  aiProvider = 'gemini';
  if (nodeEnv !== 'test') {
    console.warn(
      '[env] AI_PROVIDER is unset, but AI_API_KEY matches Google Gemini (AIza...). ' +
        'Auto-selecting provider "gemini". Set AI_PROVIDER=gemini explicitly in Render to avoid ambiguity.'
    );
  }
} else {
  aiProvider = 'openai';
  if (rawAiProvider && nodeEnv !== 'test') {
    console.warn(
      `[env] Unsupported AI_PROVIDER "${rawAiProvider}". Falling back to "openai". ` +
        `Supported values (case-insensitive, without surrounding quotes): ${Object.keys(AI_PROVIDER_BASE_URLS).join(', ')}.`
    );
  }
}

// Only fall back to OPENAI_API_KEY when the effective provider is OpenAI — never send
// an OpenAI key to Gemini, Groq, or OpenRouter when AI_API_KEY is missing.
let aiApiKey = null;
let aiApiKeySource = 'none';
if (directAiApiKey) {
  aiApiKey = directAiApiKey;
  aiApiKeySource = 'AI_API_KEY';
} else if (aiProvider === 'openai' && openaiApiKey) {
  aiApiKey = openaiApiKey;
  aiApiKeySource = 'OPENAI_API_KEY';
} else if (openaiApiKey && aiProvider !== 'openai' && nodeEnv !== 'test') {
  console.warn(
    `[env] AI_API_KEY is empty for AI_PROVIDER="${aiProvider}". OPENAI_API_KEY will NOT be sent to ${aiProvider}. ` +
      'Set AI_API_KEY to the matching provider API key in Render.'
  );
}

const aiModel = cleanEnvString(process.env.AI_MODEL) || AI_PROVIDER_DEFAULT_MODELS[aiProvider] || openaiModel;
const aiBaseUrl = (
  rawAiBaseUrl ||
  AI_PROVIDER_BASE_URLS[aiProvider] ||
  openaiBaseUrl ||
  'https://api.openai.com/v1'
).replace(/\/+$/, '');

if (
  nodeEnv !== 'test' &&
  aiProvider === 'gemini' &&
  rawAiBaseUrl &&
  !/\/openai(\/chat\/completions)?\/?$/i.test(rawAiBaseUrl)
) {
  console.warn(
    `[env] AI_BASE_URL "${aiBaseUrl}" for provider "gemini" should use the OpenAI-compatible endpoint ` +
      '"https://generativelanguage.googleapis.com/v1beta/openai" (or leave AI_BASE_URL unset).'
  );
}

if (
  nodeEnv !== 'test' &&
  aiProvider === 'openai' &&
  /generativelanguage\.googleapis\.com|openrouter\.ai|api\.groq\.com/i.test(aiBaseUrl)
) {
  console.warn(
    `[env] AI_PROVIDER resolves to "openai" but AI_BASE_URL points to another provider's host (${aiBaseUrl}). ` +
      'Set AI_PROVIDER to the matching provider (gemini | groq | openrouter) or fix AI_BASE_URL.'
  );
}

const pagespeedApiKey = process.env.PAGESPEED_API_KEY?.trim() || null;

// Live HTTP reachability check runs by default in development/production.
// In test mode it is opt-in so offline unit tests stay deterministic.
const verifyUrlReachability =
  nodeEnv === 'test'
    ? process.env.VERIFY_URL_REACHABILITY?.trim().toLowerCase() === 'true'
    : process.env.VERIFY_URL_REACHABILITY?.trim().toLowerCase() !== 'false';

const razorpayKeyId = process.env.RAZORPAY_KEY_ID?.trim() || null;
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || null;
const razorpayWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || null;

// Billing provider selection: explicit BILLING_PROVIDER ('razorpay' | 'mock'), or
// automatic fallback to 'mock' when neither Razorpay key nor secret is configured.
const rawBillingProvider = process.env.BILLING_PROVIDER?.trim().toLowerCase() || '';
const billingProvider =
  rawBillingProvider === 'mock'
    ? 'mock'
    : rawBillingProvider === 'razorpay'
      ? 'razorpay'
      : !razorpayKeyId && !razorpayKeySecret
        ? 'mock'
        : 'razorpay';

// 6. Allowed client/CORS origins from CLIENT_URL (single origin or comma-separated list).
// The first origin is also used to build password reset links (`env.clientUrl`).
const rawClientOrigins = (process.env.CLIENT_URL || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

if (nodeEnv === 'production' && rawClientOrigins.length === 0) {
  throw new Error(
    'CLIENT_URL must be set to at least one public https:// frontend origin when NODE_ENV=production.'
  );
}

const clientOriginInputs =
  rawClientOrigins.length > 0 ? rawClientOrigins : ['http://localhost:5173'];

const parseClientOrigin = (rawOrigin) => {
  if (rawOrigin.includes('*')) {
    throw new Error(
      'CLIENT_URL must list explicit origins only; wildcards (*) are not allowed.'
    );
  }

  let parsed;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    throw new Error(`CLIENT_URL entry "${rawOrigin}" must be a valid http(s) URL.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`CLIENT_URL entry "${rawOrigin}" must use http or https.`);
  }

  if (
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      `CLIENT_URL entry "${rawOrigin}" must be an origin only (scheme + host, no path, query, hash, or credentials).`
    );
  }

  if (nodeEnv === 'production') {
    const hostname = parsed.hostname.toLowerCase();
    const isLocalhost =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '[::1]';

    if (parsed.protocol !== 'https:' || isLocalhost) {
      throw new Error(
        `CLIENT_URL entry "${rawOrigin}" must be a public https:// origin when NODE_ENV=production.`
      );
    }
  }

  // Normalizes away trailing slashes (Origin headers never include a trailing slash).
  return parsed.origin;
};

const corsOrigins = Object.freeze([
  ...new Set(clientOriginInputs.map(parseClientOrigin)),
]);

// 7. Export immutable environment configuration
export const env = Object.freeze({
  port,
  mongoUri: process.env.MONGO_URI.trim(),

  jwtAccessSecret: accessSecret,
  jwtRefreshSecret: refreshSecret,

  accessTokenExpiresIn: accessTokenDuration.jwtExpiresIn,
  refreshTokenExpiresIn: refreshTokenDuration.jwtExpiresIn,

  accessTokenTtlMs: accessTokenDuration.ttlMs,
  refreshTokenTtlMs: refreshTokenDuration.ttlMs,

  clientUrl: corsOrigins[0],
  corsOrigins,

  enableCronJobs,
  cronTimezone: 'UTC',

  openaiApiKey,
  openaiModel,
  openaiBaseUrl,
  openaiTimeoutMs,

  aiProvider,
  aiApiKey,
  aiApiKeySource,
  aiModel,
  aiBaseUrl,
  pagespeedApiKey,
  verifyUrlReachability,

  billingProvider,
  razorpayKeyId,
  razorpayKeySecret,
  razorpayWebhookSecret,

  nodeEnv,
  isProduction: nodeEnv === 'production',
});
