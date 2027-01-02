import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENV_MODULE_URL = pathToFileURL(path.resolve(__dirname, '../src/config/env.js')).href;

// Isolated temp cwd so dotenv never loads the developer's real server/.env file.
const tempCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'flowpilot-ai-env-test-'));

after(() => {
  fs.rmSync(tempCwd, { recursive: true, force: true });
});

const resolveEnvInChild = (extraEnv = {}) => {
  const childEnv = {
    // Minimal OS vars needed for Node to start on Windows/POSIX; do NOT inherit
    // parent AI_API_KEY / OPENAI_API_KEY so unset tests are truly unset.
    PATH: process.env.PATH || '',
    SystemRoot: process.env.SystemRoot || '',
    TEMP: tempCwd,
    TMP: tempCwd,
    NODE_ENV: 'test',
    MONGO_URI: 'mongodb://127.0.0.1:27017/flowpilot-env-unit-placeholder',
    JWT_ACCESS_SECRET: 'test-only-access-secret-0123456789abcdef0123456789abcdef',
    JWT_REFRESH_SECRET: 'test-only-refresh-secret-fedcba9876543210fedcba9876543210',
    ACCESS_TOKEN_EXPIRES_IN: '15m',
    REFRESH_TOKEN_EXPIRES_IN: '7d',
    CLIENT_URL: 'http://localhost:5173',
    TEST_ENV_MODULE_URL: ENV_MODULE_URL,
    ...extraEnv,
  };

  const script = `
    const { env } = await import(process.env.TEST_ENV_MODULE_URL);
    process.stdout.write(JSON.stringify({
      aiProvider: env.aiProvider,
      aiModel: env.aiModel,
      aiBaseUrl: env.aiBaseUrl,
      aiApiKey: env.aiApiKey,
      aiApiKeySource: env.aiApiKeySource,
    }));
  `;

  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: tempCwd,
    env: childEnv,
    encoding: 'utf8',
    timeout: 30_000,
  });

  if (result.status !== 0) {
    throw new Error(`Child env resolution failed (exit ${result.status}): ${result.stderr}`);
  }
  return JSON.parse(result.stdout);
};

describe('AI environment configuration resolution', { concurrency: false }, () => {
  it('Strips quotes, whitespace, newlines, and case on AI_PROVIDER and AI_API_KEY', () => {
    const resolved = resolveEnvInChild({
      AI_PROVIDER: '  "Gemini"\r\n',
      AI_API_KEY: "  'AIzaTestKey1234567890ABCDEFGHIJ'\n",
      OPENAI_API_KEY: 'sk-test-openai-key-must-not-be-used',
    });

    assert.equal(resolved.aiProvider, 'gemini');
    assert.equal(resolved.aiApiKey, 'AIzaTestKey1234567890ABCDEFGHIJ');
    assert.equal(resolved.aiApiKeySource, 'AI_API_KEY');
    assert.equal(resolved.aiBaseUrl, 'https://generativelanguage.googleapis.com/v1beta/openai');
    assert.equal(resolved.aiModel, 'gemini-3.5-flash-lite');
  });

  it('Never falls back to OPENAI_API_KEY for non-OpenAI providers when AI_API_KEY is missing', () => {
    for (const provider of ['gemini', 'groq', 'openrouter']) {
      const resolved = resolveEnvInChild({
        AI_PROVIDER: provider,
        OPENAI_API_KEY: 'sk-test-openai-key-must-not-leak',
      });
      assert.equal(resolved.aiProvider, provider);
      assert.equal(resolved.aiApiKey, null);
      assert.equal(resolved.aiApiKeySource, 'none');
    }
  });

  it('Uses OPENAI_API_KEY fallback only for OpenAI and strips embedded key whitespace', () => {
    const legacyOpenai = resolveEnvInChild({
      OPENAI_API_KEY: '  "sk-test-legacy\nopenai"  ',
    });
    assert.equal(legacyOpenai.aiProvider, 'openai');
    assert.equal(legacyOpenai.aiApiKey, 'sk-test-legacyopenai');
    assert.equal(legacyOpenai.aiApiKeySource, 'OPENAI_API_KEY');
    assert.equal(legacyOpenai.aiBaseUrl, 'https://api.openai.com/v1');
    assert.equal(legacyOpenai.aiModel, 'gpt-4o-mini');

    const groq = resolveEnvInChild({
      AI_PROVIDER: 'GROQ',
      AI_API_KEY: 'gsk_test_123\n4567890',
      AI_BASE_URL: '"https://api.groq.com/openai/v1/"',
    });
    assert.equal(groq.aiProvider, 'groq');
    assert.equal(groq.aiApiKey, 'gsk_test_1234567890');
    assert.equal(groq.aiBaseUrl, 'https://api.groq.com/openai/v1');
  });

  it('Resolves base URL precedence and warns on unsupported AI_PROVIDER (falls back to openai)', () => {
    const customBase = resolveEnvInChild({
      AI_PROVIDER: 'openai',
      AI_API_KEY: 'sk-test-openai-primary',
      OPENAI_BASE_URL: 'https://proxy.example.com/v1/',
      AI_BASE_URL: '  "https://ai-override.example.com/v1/"  ',
    });
    assert.equal(customBase.aiBaseUrl, 'https://ai-override.example.com/v1');

    const legacyBase = resolveEnvInChild({
      AI_PROVIDER: 'openai',
      AI_API_KEY: 'sk-test-openai-primary',
      OPENAI_BASE_URL: 'https://proxy.example.com/v1/',
    });
    assert.equal(legacyBase.aiBaseUrl, 'https://proxy.example.com/v1');

    const unknownProvider = resolveEnvInChild({
      AI_PROVIDER: 'chatgpt',
      AI_API_KEY: 'sk-test-openai-primary',
    });
    assert.equal(unknownProvider.aiProvider, 'openai');
    assert.equal(unknownProvider.aiBaseUrl, 'https://api.openai.com/v1');
  });
});
