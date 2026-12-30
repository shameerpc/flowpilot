import dotenv from 'dotenv';

dotenv.config({ quiet: true });

const REQUIRED_VARIABLES = [
  'MONGO_URI',
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'ACCESS_TOKEN_EXPIRES_IN',
  'REFRESH_TOKEN_EXPIRES_IN',
];

const missingVariables = REQUIRED_VARIABLES.filter(
  (name) => !process.env[name] || !process.env[name].trim()
);

if (missingVariables.length > 0) {
  throw new Error(
    `Missing required environment variables: ${missingVariables.join(', ')}. ` +
      'Copy .env.example to .env and fill in the values.'
  );
}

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
    // Numeric strings must be numbers for jsonwebtoken to interpret them as seconds.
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

const port = Number(process.env.PORT || 5000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

const nodeEnv = process.env.NODE_ENV || 'development';

export const env = Object.freeze({
  port,
  mongoUri: process.env.MONGO_URI.trim(),
  jwtAccessSecret: process.env.JWT_ACCESS_SECRET.trim(),
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET.trim(),
  accessTokenExpiresIn: accessTokenDuration.jwtExpiresIn,
  refreshTokenExpiresIn: refreshTokenDuration.jwtExpiresIn,
  accessTokenTtlMs: accessTokenDuration.ttlMs,
  refreshTokenTtlMs: refreshTokenDuration.ttlMs,
  clientUrl: process.env.CLIENT_URL?.trim() || 'http://localhost:5173',
  nodeEnv,
  isProduction: nodeEnv === 'production',
});
