import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  getDefaultAiModel,
  normalizeAiProvider,
  type AiClassifierConfig,
  type AiProviderName,
} from "./categorize.js";
import {
  decryptSecret,
  encryptSecret,
  isEncryptedEnvelope,
  writePrivateFile,
  type EncryptedEnvelope,
} from "./crypto.js";

export type AiConfigSource = "env" | "encrypted_file";

export interface LoadedAiConfig extends AiClassifierConfig {
  source: AiConfigSource;
  envKeyVar?: string;
}

export interface AiConfigStatus {
  configured: boolean;
  provider: AiProviderName;
  model: string;
  source: AiConfigSource | "none";
  configPath: string;
  fileExists: boolean;
  hasEncryptedKeyInFile: boolean;
  envKeyVar?: string;
}

interface StoredAiConfig {
  provider: AiProviderName;
  model: string;
  apiKeyEncrypted: EncryptedEnvelope;
}

interface RawStoredAiConfig {
  provider?: unknown;
  model?: unknown;
  apiKeyEncrypted?: unknown;
}

export function resolveAiConfigPath(
  env: Record<string, string | undefined> = process.env,
): string {
  const fromEnv = env.TRANKI_AI_CONFIG_PATH?.trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), ".tranki", "ai-config.json");
}

function readStoredAiConfig(configPath: string): {
  fileExists: boolean;
  provider?: AiProviderName;
  model?: string;
  apiKeyEncrypted?: EncryptedEnvelope;
} {
  if (!existsSync(configPath)) {
    return { fileExists: false };
  }
  const raw = readFileSync(configPath, "utf8");
  const parsed = JSON.parse(raw) as RawStoredAiConfig;
  const provider =
    typeof parsed.provider === "string" && parsed.provider.trim().length > 0
      ? normalizeAiProvider(parsed.provider)
      : undefined;
  const model =
    typeof parsed.model === "string" && parsed.model.trim().length > 0
      ? parsed.model.trim()
      : undefined;
  const apiKeyEncrypted = isEncryptedEnvelope(parsed.apiKeyEncrypted)
    ? parsed.apiKeyEncrypted
    : undefined;

  return {
    fileExists: true,
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(apiKeyEncrypted ? { apiKeyEncrypted } : {}),
  };
}

function resolveEnvApiKey(
  provider: AiProviderName,
  env: Record<string, string | undefined>,
): { apiKey: string; envVar: string } | undefined {
  const generic = env.AI_API_KEY?.trim();
  if (generic) return { apiKey: generic, envVar: "AI_API_KEY" };

  if (provider === "google") {
    const gemini = env.GEMINI_API_KEY?.trim();
    if (gemini) return { apiKey: gemini, envVar: "GEMINI_API_KEY" };
    const google = env.GOOGLE_GENERATIVE_AI_API_KEY?.trim();
    if (google) {
      return { apiKey: google, envVar: "GOOGLE_GENERATIVE_AI_API_KEY" };
    }
    return undefined;
  }

  if (provider === "openai") {
    const openai = env.OPENAI_API_KEY?.trim();
    if (openai) return { apiKey: openai, envVar: "OPENAI_API_KEY" };
    return undefined;
  }

  const anthropic = env.ANTHROPIC_API_KEY?.trim();
  if (anthropic) return { apiKey: anthropic, envVar: "ANTHROPIC_API_KEY" };
  return undefined;
}

function resolveEffectiveProvider(
  storedProvider: AiProviderName | undefined,
  env: Record<string, string | undefined>,
): AiProviderName {
  if (env.AI_PROVIDER?.trim()) {
    return normalizeAiProvider(env.AI_PROVIDER);
  }
  if (storedProvider) {
    return storedProvider;
  }
  // If no explicit provider or saved config exists, infer from provider-specific env keys
  if (
    !env.AI_API_KEY?.trim() &&
    !env.GEMINI_API_KEY?.trim() &&
    !env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()
  ) {
    if (env.OPENAI_API_KEY?.trim()) return "openai";
    if (env.ANTHROPIC_API_KEY?.trim()) return "anthropic";
  }
  return "google";
}

function resolveEffectiveModel(
  provider: AiProviderName,
  stored: { provider?: AiProviderName; model?: string },
  env: Record<string, string | undefined>,
): string {
  const fromEnv = env.AI_MODEL?.trim();
  if (fromEnv) return fromEnv;

  const providerChangedByEnv =
    Boolean(env.AI_PROVIDER?.trim()) &&
    stored.provider !== undefined &&
    stored.provider !== provider;

  if (!providerChangedByEnv && stored.model) {
    return stored.model;
  }
  return getDefaultAiModel(provider);
}

/**
 * Saves AI configuration to disk with `0600` permissions and AES-256-GCM encrypted API key.
 * Plaintext `apiKey` is NEVER written to disk.
 */
export function saveAiConfig(
  cfg: AiClassifierConfig,
  configPath: string = resolveAiConfigPath(),
  env: Record<string, string | undefined> = process.env,
): void {
  const provider = normalizeAiProvider(cfg.provider);
  const apiKey = cfg.apiKey.trim();
  if (!apiKey) {
    throw new Error("API key is required to save AI configuration.");
  }
  const model = cfg.model.trim() || getDefaultAiModel(provider);

  const apiKeyEncrypted = encryptSecret(apiKey, {
    keyDir: dirname(configPath),
    env,
  });

  const toStore: StoredAiConfig = {
    provider,
    model,
    apiKeyEncrypted,
  };

  writePrivateFile(configPath, JSON.stringify(toStore, null, 2) + "\n");
}

/**
 * Inspects AI configuration metadata without decrypting or exposing the API key.
 */
export function inspectAiConfig(
  configPath?: string,
  env: Record<string, string | undefined> = process.env,
): AiConfigStatus {
  const resolvedPath = configPath ?? resolveAiConfigPath(env);
  const stored = readStoredAiConfig(resolvedPath);
  const provider = resolveEffectiveProvider(stored.provider, env);
  const model = resolveEffectiveModel(provider, stored, env);
  const envKey = resolveEnvApiKey(provider, env);
  const hasEncryptedKeyInFile = Boolean(stored.apiKeyEncrypted);
  const fileKeyMatchesProvider =
    hasEncryptedKeyInFile &&
    (stored.provider === undefined || stored.provider === provider);

  if (envKey) {
    return {
      configured: true,
      provider,
      model,
      source: "env",
      configPath: resolvedPath,
      fileExists: stored.fileExists,
      hasEncryptedKeyInFile,
      envKeyVar: envKey.envVar,
    };
  }

  if (fileKeyMatchesProvider) {
    return {
      configured: true,
      provider,
      model,
      source: "encrypted_file",
      configPath: resolvedPath,
      fileExists: stored.fileExists,
      hasEncryptedKeyInFile,
    };
  }

  return {
    configured: false,
    provider,
    model,
    source: "none",
    configPath: resolvedPath,
    fileExists: stored.fileExists,
    hasEncryptedKeyInFile,
  };
}

/**
 * Loads AI configuration merging encrypted file storage with environment variables
 * (environment variables take precedence; stored secret is NOT decrypted when overridden by env).
 */
export function loadAiConfig(
  configPath?: string,
  env: Record<string, string | undefined> = process.env,
): LoadedAiConfig | undefined {
  const resolvedPath = configPath ?? resolveAiConfigPath(env);
  const stored = readStoredAiConfig(resolvedPath);
  const provider = resolveEffectiveProvider(stored.provider, env);
  const model = resolveEffectiveModel(provider, stored, env);
  const envKey = resolveEnvApiKey(provider, env);

  if (envKey) {
    return {
      provider,
      model,
      apiKey: envKey.apiKey,
      source: "env",
      envKeyVar: envKey.envVar,
    };
  }

  const fileKeyMatchesProvider =
    Boolean(stored.apiKeyEncrypted) &&
    (stored.provider === undefined || stored.provider === provider);

  if (fileKeyMatchesProvider && stored.apiKeyEncrypted) {
    const apiKey = decryptSecret(stored.apiKeyEncrypted, {
      keyDir: dirname(resolvedPath),
      env,
    }).trim();
    if (!apiKey) return undefined;
    return {
      provider,
      model,
      apiKey,
      source: "encrypted_file",
    };
  }

  return undefined;
}

/**
 * Deletes the saved AI config file if present.
 */
export function clearAiConfig(
  configPath: string = resolveAiConfigPath(),
): boolean {
  if (!existsSync(configPath)) return false;
  unlinkSync(configPath);
  return true;
}
