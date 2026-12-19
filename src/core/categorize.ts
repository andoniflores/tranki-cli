import type {
  CategorizationRule,
  CategorySource,
  TransactionDirection,
} from "./types.js";

export interface CatalogRule {
  pattern: string;
  categoryKey: string;
  direction?: TransactionDirection;
}

/**
 * Expanded Chilean merchant catalog (zero LLM token cost).
 * Order matters: more specific patterns come before broader ones (e.g. UBER EATS before UBER).
 */
export const CHILEAN_MERCHANT_CATALOG: readonly CatalogRule[] = [
  // Delivery (check before transport so UBER EATS matches delivery, not UBER)
  { pattern: "UBER EATS", categoryKey: "delivery" },
  { pattern: "UBEREATS", categoryKey: "delivery" },
  { pattern: "PEDIDOSYA", categoryKey: "delivery" },
  { pattern: "PEDIDOS YA", categoryKey: "delivery" },
  { pattern: "RAPPI", categoryKey: "delivery" },
  { pattern: "CORNERSHOP", categoryKey: "delivery" },
  { pattern: "JUSTO", categoryKey: "delivery" },

  // Groceries / Supermercados
  { pattern: "JUMBO", categoryKey: "groceries" },
  { pattern: "LIDER", categoryKey: "groceries" },
  { pattern: "EXPRESS DE LIDER", categoryKey: "groceries" },
  { pattern: "UNIMARC", categoryKey: "groceries" },
  { pattern: "SANTA ISABEL", categoryKey: "groceries" },
  { pattern: "TOTTUS", categoryKey: "groceries" },
  { pattern: "ACUENTA", categoryKey: "groceries" },
  { pattern: "MAYORISTA 10", categoryKey: "groceries" },
  { pattern: "ALVI", categoryKey: "groceries" },
  { pattern: "EKONO", categoryKey: "groceries" },
  { pattern: "OK MARKET", categoryKey: "groceries" },
  { pattern: "OXXO", categoryKey: "groceries" },
  { pattern: "SPID", categoryKey: "groceries" },
  { pattern: "LA VEGA", categoryKey: "groceries" },
  { pattern: "SUPERMERCADO", categoryKey: "groceries" },

  // Transport & Fuel
  { pattern: "COPEC", categoryKey: "transport" },
  { pattern: "SHELL", categoryKey: "transport" },
  { pattern: "PETROBRAS", categoryKey: "transport" },
  { pattern: "ARAMCO", categoryKey: "transport" },
  { pattern: "METRO DE SANTIAGO", categoryKey: "transport" },
  { pattern: "CARGA BIP", categoryKey: "transport" },
  { pattern: "TARJETA BIP", categoryKey: "transport" },
  { pattern: "RED MOVILIDAD", categoryKey: "transport" },
  { pattern: "UBER", categoryKey: "transport" },
  { pattern: "CABIFY", categoryKey: "transport" },
  { pattern: "DIDI", categoryKey: "transport" },
  { pattern: "AUTOPISTA CENTRAL", categoryKey: "transport" },
  { pattern: "COSTANERA NORTE", categoryKey: "transport" },
  { pattern: "VESPUCIO NORTE", categoryKey: "transport" },
  { pattern: "VESPUCIO SUR", categoryKey: "transport" },
  { pattern: "TAG TOTAL", categoryKey: "transport" },
  { pattern: "ESTACIONAMIENTO", categoryKey: "transport" },
  { pattern: "SABA", categoryKey: "transport" },

  // Utilities & Telecom
  { pattern: "ENEL", categoryKey: "utilities" },
  { pattern: "CGE", categoryKey: "utilities" },
  { pattern: "CHILQUINTA", categoryKey: "utilities" },
  { pattern: "AGUAS ANDINAS", categoryKey: "utilities" },
  { pattern: "ESVAL", categoryKey: "utilities" },
  { pattern: "ESSBIO", categoryKey: "utilities" },
  { pattern: "METROGAS", categoryKey: "utilities" },
  { pattern: "LIPIGAS", categoryKey: "utilities" },
  { pattern: "ABASTIBLE", categoryKey: "utilities" },
  { pattern: "GASCO", categoryKey: "utilities" },
  { pattern: "ENTEL", categoryKey: "utilities" },
  { pattern: "MOVISTAR", categoryKey: "utilities" },
  { pattern: "WOM", categoryKey: "utilities" },
  { pattern: "CLARO CHILE", categoryKey: "utilities" },
  { pattern: "VTR", categoryKey: "utilities" },
  { pattern: "MUNDO PACIFICO", categoryKey: "utilities" },
  { pattern: "GTD", categoryKey: "utilities" },
  { pattern: "GASTOS COMUNES", categoryKey: "housing" },
  { pattern: "COMUNIDADFELIZ", categoryKey: "housing" },
  { pattern: "EDIPRO", categoryKey: "housing" },
  { pattern: "ARRIENDO", categoryKey: "housing" },
  { pattern: "DIVIDENDO", categoryKey: "housing" },

  // Health & Pharmacy
  { pattern: "CRUZ VERDE", categoryKey: "health" },
  { pattern: "SALCOBRAND", categoryKey: "health" },
  { pattern: "FARMACIAS AHUMADA", categoryKey: "health" },
  { pattern: "FASA", categoryKey: "health" },
  { pattern: "DR SIMI", categoryKey: "health" },
  { pattern: "DOCTOR SIMI", categoryKey: "health" },
  { pattern: "FARMACIA", categoryKey: "health" },
  { pattern: "INTEGRAMEDICA", categoryKey: "health" },
  { pattern: "REDSALUD", categoryKey: "health" },
  { pattern: "CLINICA ALEMANA", categoryKey: "health" },
  { pattern: "CLINICA LAS CONDES", categoryKey: "health" },
  { pattern: "CLINICA SANTA MARIA", categoryKey: "health" },
  { pattern: "UC CHRISTUS", categoryKey: "health" },
  { pattern: "FONASA", categoryKey: "health" },
  { pattern: "ISAPRE", categoryKey: "health" },
  { pattern: "CONSALUD", categoryKey: "health" },
  { pattern: "COLMENA", categoryKey: "health" },
  { pattern: "BANMEDICA", categoryKey: "health" },

  // Subscriptions & Digital Services
  { pattern: "NETFLIX", categoryKey: "subscriptions" },
  { pattern: "SPOTIFY", categoryKey: "subscriptions" },
  { pattern: "DISNEY PLUS", categoryKey: "subscriptions" },
  { pattern: "DISNEY+", categoryKey: "subscriptions" },
  { pattern: "HBO", categoryKey: "subscriptions" },
  { pattern: "MAX.COM", categoryKey: "subscriptions" },
  { pattern: "AMAZON PRIME", categoryKey: "subscriptions" },
  { pattern: "PRIME VIDEO", categoryKey: "subscriptions" },
  { pattern: "YOUTUBE", categoryKey: "subscriptions" },
  { pattern: "APPLE.COM/BILL", categoryKey: "subscriptions" },
  { pattern: "ICLOUD", categoryKey: "subscriptions" },
  { pattern: "GOOGLE ONE", categoryKey: "subscriptions" },
  { pattern: "GOOGLE STORAGE", categoryKey: "subscriptions" },
  { pattern: "OPENAI", categoryKey: "subscriptions" },
  { pattern: "CHATGPT", categoryKey: "subscriptions" },
  { pattern: "ANTHROPIC", categoryKey: "subscriptions" },
  { pattern: "CLAUDE.AI", categoryKey: "subscriptions" },
  { pattern: "GITHUB", categoryKey: "subscriptions" },
  { pattern: "MICROSOFT", categoryKey: "subscriptions" },
  { pattern: "SMART FIT", categoryKey: "subscriptions" },
  { pattern: "SMARTFIT", categoryKey: "subscriptions" },
  { pattern: "PACIFIC FITNESS", categoryKey: "subscriptions" },

  // Dining & Coffee
  { pattern: "STARBUCKS", categoryKey: "dining" },
  { pattern: "JUAN VALDEZ", categoryKey: "dining" },
  { pattern: "CASTANO", categoryKey: "dining" },
  { pattern: "DUNKIN", categoryKey: "dining" },
  { pattern: "MCDONALDS", categoryKey: "dining" },
  { pattern: "MCDONALD", categoryKey: "dining" },
  { pattern: "BURGER KING", categoryKey: "dining" },
  { pattern: "KFC", categoryKey: "dining" },
  { pattern: "SUBWAY", categoryKey: "dining" },
  { pattern: "DOMINOS", categoryKey: "dining" },
  { pattern: "PAPA JOHNS", categoryKey: "dining" },
  { pattern: "MELT PIZZAS", categoryKey: "dining" },
  { pattern: "SUSHI", categoryKey: "dining" },
  { pattern: "CAFE ", categoryKey: "dining" },
  { pattern: "CAFETERIA", categoryKey: "dining" },
  { pattern: "RESTAURANT", categoryKey: "dining" },
  { pattern: "RESTORAN", categoryKey: "dining" },
  { pattern: "BAR ", categoryKey: "dining" },

  // Shopping & Retail
  { pattern: "SODIMAC", categoryKey: "shopping" },
  { pattern: "HOMECENTER", categoryKey: "shopping" },
  { pattern: "EASY ", categoryKey: "shopping" },
  { pattern: "IKEA", categoryKey: "shopping" },
  { pattern: "FALABELLA.COM", categoryKey: "shopping" },
  { pattern: "PARIS ", categoryKey: "shopping" },
  { pattern: "RIPLEY", categoryKey: "shopping" },
  { pattern: "MERCADOLIBRE", categoryKey: "shopping" },
  { pattern: "MERCADO LIBRE", categoryKey: "shopping" },
  { pattern: "ALIEXPRESS", categoryKey: "shopping" },
  { pattern: "AMAZON.COM", categoryKey: "shopping" },
  { pattern: "DECATHLON", categoryKey: "shopping" },
  { pattern: "H&M", categoryKey: "shopping" },
  { pattern: "ZARA", categoryKey: "shopping" },
  { pattern: "CASAIDEAS", categoryKey: "shopping" },

  // Entertainment
  { pattern: "CINEPOLIS", categoryKey: "entertainment" },
  { pattern: "CINEMARK", categoryKey: "entertainment" },
  { pattern: "CINEPLANET", categoryKey: "entertainment" },
  { pattern: "PUNTOTICKET", categoryKey: "entertainment" },
  { pattern: "TICKETMASTER", categoryKey: "entertainment" },
  { pattern: "STEAM", categoryKey: "entertainment" },
  { pattern: "PLAYSTATION", categoryKey: "entertainment" },
  { pattern: "NINTENDO", categoryKey: "entertainment" },

  // Pets
  { pattern: "PETCO", categoryKey: "pets" },
  { pattern: "SUPERZOO", categoryKey: "pets" },
  { pattern: "VETERINARIA", categoryKey: "pets" },
  { pattern: "LA PET", categoryKey: "pets" },

  // Travel
  { pattern: "LATAM AIRLINES", categoryKey: "travel" },
  { pattern: "SKY AIRLINE", categoryKey: "travel" },
  { pattern: "JETSMART", categoryKey: "travel" },
  { pattern: "AIRBNB", categoryKey: "travel" },
  { pattern: "BOOKING.COM", categoryKey: "travel" },

  // Bank Fees & Interest
  { pattern: "COMISION MANTENCION", categoryKey: "fees" },
  { pattern: "MANTENCION", categoryKey: "fees" },
  { pattern: "COMISION ADMINISTRACION", categoryKey: "fees" },
  { pattern: "IMPUESTO DE TIMBRES", categoryKey: "fees" },
  { pattern: "INTERESES POR MORA", categoryKey: "fees" },
  { pattern: "INTERES ROTATIVO", categoryKey: "fees" },
  { pattern: "SEGURO DESGRAVAMEN", categoryKey: "fees" },
  { pattern: "COBRO COMISION", categoryKey: "fees" },

  // Income (credits only)
  { pattern: "ABONO SUELDO", categoryKey: "income", direction: "credit" },
  { pattern: "REMUNERACION", categoryKey: "income", direction: "credit" },
  { pattern: "SUELDO", categoryKey: "income", direction: "credit" },
  { pattern: "HONORARIOS", categoryKey: "income", direction: "credit" },
  { pattern: "DEVOLUCION IMPUESTOS", categoryKey: "income", direction: "credit" },
  { pattern: "BOLETA DE HONORARIOS", categoryKey: "income", direction: "credit" },
];

export interface ResolvedCategory {
  categoryKey: string;
  source: CategorySource;
}

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
}

/**
 * Deterministic rule-first categorization:
 * 1. User CategorizationRules (priority ascending)
 * 2. Shared Chilean Merchant Catalog
 */
export function resolveCategoryByRules(input: {
  normalizedMerchant: string;
  rawDescription: string;
  direction: TransactionDirection;
  userRules: readonly CategorizationRule[];
}): ResolvedCategory | undefined {
  const haystack = `${normalizeText(input.normalizedMerchant)} ${normalizeText(input.rawDescription)}`;

  for (const rule of input.userRules) {
    if (rule.matchType === "regex") {
      try {
        const re = new RegExp(rule.pattern, "i");
        if (re.test(haystack)) {
          return {
            categoryKey: rule.categoryKey,
            source: rule.source === "catalog" ? "chilean_catalog" : "user_rule",
          };
        }
      } catch {
        // Ignore invalid user regex
      }
    } else {
      const needle = normalizeText(rule.pattern);
      if (needle.length > 0 && haystack.includes(needle)) {
        return {
          categoryKey: rule.categoryKey,
          source: rule.source === "catalog" ? "chilean_catalog" : "user_rule",
        };
      }
    }
  }

  for (const rule of CHILEAN_MERCHANT_CATALOG) {
    if (rule.direction && rule.direction !== input.direction) {
      continue;
    }
    if (haystack.includes(rule.pattern)) {
      return {
        categoryKey: rule.categoryKey,
        source: "chilean_catalog",
      };
    }
  }

  return undefined;
}

export type AiProviderName = "google" | "openai" | "anthropic";

export const DEFAULT_AI_MODELS: Readonly<Record<AiProviderName, string>> = {
  google: "gemini-3.5-flash-lite",
  openai: "gpt-4o-mini",
  anthropic: "claude-3-5-haiku-latest",
};

export function getDefaultAiModel(provider: AiProviderName): string {
  return DEFAULT_AI_MODELS[provider];
}

export function normalizeAiProvider(raw: string): AiProviderName {
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === "google" ||
    normalized === "openai" ||
    normalized === "anthropic"
  ) {
    return normalized;
  }
  throw new Error(
    `Unsupported AI_PROVIDER: "${raw}". Use "google", "openai", or "anthropic".`,
  );
}

export interface AiClassifierConfig {
  provider: AiProviderName;
  model: string;
  apiKey: string;
}

export interface AiClassifyLimits {
  maxMerchants: number;
  batchSize: number;
  maxRequests: number;
  maxOutputTokens: number;
  delayMs: number;
  timeoutMs: number;
}

export const DEFAULT_AI_LIMITS: Readonly<AiClassifyLimits> = {
  maxMerchants: 60,
  batchSize: 50,
  maxRequests: 1,
  maxOutputTokens: 2048,
  delayMs: 1000,
  timeoutMs: 30_000,
};

function parseEnvInt(
  env: Record<string, string | undefined>,
  key: string,
  minValue: number,
): number | undefined {
  const raw = env[key]?.trim();
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || String(parsed) !== raw || parsed < minValue) {
    throw new Error(
      `Invalid ${key}="${raw}". Expected an integer >= ${minValue}.`,
    );
  }
  return parsed;
}

function validateLimitInt(name: string, value: number, minValue: number): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < minValue) {
    throw new Error(
      `Invalid ${name}=${value}. Expected an integer >= ${minValue}.`,
    );
  }
  return value;
}

export function readAiLimitsFromEnv(
  env: Record<string, string | undefined> = process.env,
): AiClassifyLimits {
  return {
    maxMerchants:
      parseEnvInt(env, "AI_MAX_MERCHANTS", 1) ?? DEFAULT_AI_LIMITS.maxMerchants,
    batchSize:
      parseEnvInt(env, "AI_BATCH_SIZE", 1) ?? DEFAULT_AI_LIMITS.batchSize,
    maxRequests:
      parseEnvInt(env, "AI_MAX_REQUESTS", 1) ?? DEFAULT_AI_LIMITS.maxRequests,
    maxOutputTokens:
      parseEnvInt(env, "AI_MAX_OUTPUT_TOKENS", 1) ??
      DEFAULT_AI_LIMITS.maxOutputTokens,
    delayMs: parseEnvInt(env, "AI_DELAY_MS", 0) ?? DEFAULT_AI_LIMITS.delayMs,
    timeoutMs:
      parseEnvInt(env, "AI_TIMEOUT_MS", 1) ?? DEFAULT_AI_LIMITS.timeoutMs,
  };
}

export function normalizeAiClassifyLimits(
  limits: Partial<AiClassifyLimits> = {},
): AiClassifyLimits {
  return {
    maxMerchants: validateLimitInt(
      "maxMerchants",
      limits.maxMerchants ?? DEFAULT_AI_LIMITS.maxMerchants,
      1,
    ),
    batchSize: validateLimitInt(
      "batchSize",
      limits.batchSize ?? DEFAULT_AI_LIMITS.batchSize,
      1,
    ),
    maxRequests: validateLimitInt(
      "maxRequests",
      limits.maxRequests ?? DEFAULT_AI_LIMITS.maxRequests,
      1,
    ),
    maxOutputTokens: validateLimitInt(
      "maxOutputTokens",
      limits.maxOutputTokens ?? DEFAULT_AI_LIMITS.maxOutputTokens,
      1,
    ),
    delayMs: validateLimitInt(
      "delayMs",
      limits.delayMs ?? DEFAULT_AI_LIMITS.delayMs,
      0,
    ),
    timeoutMs: validateLimitInt(
      "timeoutMs",
      limits.timeoutMs ?? DEFAULT_AI_LIMITS.timeoutMs,
      1,
    ),
  };
}

export function resolveAiClassifyLimits(
  overrides: Partial<AiClassifyLimits> = {},
  env: Record<string, string | undefined> = process.env,
): AiClassifyLimits {
  const fromEnv = readAiLimitsFromEnv(env);
  return normalizeAiClassifyLimits({
    maxMerchants: overrides.maxMerchants ?? fromEnv.maxMerchants,
    batchSize: overrides.batchSize ?? fromEnv.batchSize,
    maxRequests: overrides.maxRequests ?? fromEnv.maxRequests,
    maxOutputTokens: overrides.maxOutputTokens ?? fromEnv.maxOutputTokens,
    delayMs: overrides.delayMs ?? fromEnv.delayMs,
    timeoutMs: overrides.timeoutMs ?? fromEnv.timeoutMs,
  });
}

export function readAiConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): AiClassifierConfig | undefined {
  const provider = normalizeAiProvider(env.AI_PROVIDER ?? "google");

  const apiKey =
    env.AI_API_KEY?.trim() ||
    (provider === "google"
      ? env.GEMINI_API_KEY?.trim() || env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()
      : provider === "openai"
        ? env.OPENAI_API_KEY?.trim()
        : env.ANTHROPIC_API_KEY?.trim());

  if (!apiKey) return undefined;

  return {
    provider,
    model: env.AI_MODEL?.trim() || getDefaultAiModel(provider),
    apiKey,
  };
}

export interface AiCategorizationEstimate {
  totalUniqueMerchants: number;
  merchantsToSend: number;
  merchantsSkipped: number;
  plannedBatches: number;
  plannedRequests: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
}

export interface AiTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AiBatchResult {
  batchIndex: number;
  totalBatches: number;
  merchantsSent: string[];
  classifications: Record<string, string>;
  usage: AiTokenUsage;
}

export interface AiClassifyHooks {
  onBatchStart?: (info: {
    batchIndex: number;
    totalBatches: number;
    merchants: string[];
  }) => void | Promise<void>;
  onBatchComplete?: (batchResult: AiBatchResult) => void | Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

export type AiStoppedReason = "completed" | "max_requests" | "rate_limited";

export interface AiBatchedClassifyResult {
  classifications: Record<string, string>;
  requestsMade: number;
  batchesCompleted: number;
  merchantsSent: number;
  merchantsClassified: number;
  merchantsSkipped: number;
  stoppedReason: AiStoppedReason;
  rateLimitMessage?: string;
  usage: AiTokenUsage;
}

function buildClassifyPrompt(
  merchants: readonly string[],
  allowedCategoryKeys: readonly string[],
): string {
  return [
    "Classify each Chilean bank merchant description into exactly ONE category key from the allowed list.",
    `Allowed category keys: ${allowedCategoryKeys.join(", ")}`,
    "Return ONLY a valid JSON object mapping each exact merchant string to its category key (no markdown, no explanation).",
    "Merchants:",
    JSON.stringify(merchants),
  ].join("\n");
}

function chunkMerchants(
  merchants: readonly string[],
  batchSize: number,
): string[][] {
  const batches: string[][] = [];
  for (let i = 0; i < merchants.length; i += batchSize) {
    batches.push(merchants.slice(i, i + batchSize));
  }
  return batches;
}

function estimateTokensFromChars(chars: number): number {
  if (chars <= 0) return 0;
  return Math.ceil(chars / 4);
}

/**
 * Computes exact batch plan and token estimates without calling any external API.
 */
export function estimateAiCategorization(
  merchants: readonly string[],
  allowedCategoryKeys: readonly string[],
  limits: Partial<AiClassifyLimits> = {},
): AiCategorizationEstimate {
  const lim = normalizeAiClassifyLimits(limits);
  const unique = [...new Set(merchants)];
  const totalUniqueMerchants = unique.length;

  if (totalUniqueMerchants === 0) {
    return {
      totalUniqueMerchants: 0,
      merchantsToSend: 0,
      merchantsSkipped: 0,
      plannedBatches: 0,
      plannedRequests: 0,
      estimatedInputTokens: 0,
      estimatedOutputTokens: 0,
    };
  }

  const maxDeliverable = Math.min(
    totalUniqueMerchants,
    lim.maxMerchants,
    lim.batchSize * lim.maxRequests,
  );
  const toSend = unique.slice(0, maxDeliverable);
  const batches = chunkMerchants(toSend, lim.batchSize);

  const avgCategoryLen =
    allowedCategoryKeys.length > 0
      ? allowedCategoryKeys.reduce((acc, k) => acc + k.length, 0) /
        allowedCategoryKeys.length
      : 10;

  let estimatedInputTokens = 0;
  let estimatedOutputTokens = 0;

  for (const batch of batches) {
    const prompt = buildClassifyPrompt(batch, allowedCategoryKeys);
    estimatedInputTokens += estimateTokensFromChars(prompt.length);

    // Approximate JSON response size: {"MERCHANT":"category",...}
    const outputChars =
      2 +
      batch.reduce(
        (acc, m) => acc + JSON.stringify(m).length + Math.ceil(avgCategoryLen) + 5,
        0,
      );
    estimatedOutputTokens += Math.min(
      lim.maxOutputTokens,
      estimateTokensFromChars(outputChars),
    );
  }

  return {
    totalUniqueMerchants,
    merchantsToSend: toSend.length,
    merchantsSkipped: totalUniqueMerchants - toSend.length,
    plannedBatches: batches.length,
    plannedRequests: batches.length,
    estimatedInputTokens,
    estimatedOutputTokens,
  };
}

interface ProviderCallSuccess {
  ok: true;
  rawText: string;
  usage: AiTokenUsage;
}

interface ProviderCallRateLimited {
  ok: false;
  rateLimited: true;
  message: string;
}

type ProviderCallResult = ProviderCallSuccess | ProviderCallRateLimited;

async function callAiProviderBatch(
  prompt: string,
  config: AiClassifierConfig,
  limits: AiClassifyLimits,
): Promise<ProviderCallResult> {
  const signal = AbortSignal.timeout(limits.timeoutMs);

  if (config.provider === "google") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": config.apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0,
          maxOutputTokens: limits.maxOutputTokens,
        },
      }),
      signal,
    });
    if (res.status === 429) {
      const body = await res.text().catch(() => "");
      return {
        ok: false,
        rateLimited: true,
        message: `Gemini API rate limited (429)${body ? `: ${body.slice(0, 300)}` : ""}`,
      };
    }
    if (!res.ok) {
      throw new Error(`Gemini API error (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
    };
    const inputTokens = json.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens = json.usageMetadata?.candidatesTokenCount ?? 0;
    const totalTokens =
      json.usageMetadata?.totalTokenCount ?? inputTokens + outputTokens;
    return {
      ok: true,
      rawText: json.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}",
      usage: { inputTokens, outputTokens, totalTokens },
    };
  }

  if (config.provider === "openai") {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        max_tokens: limits.maxOutputTokens,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: prompt }],
      }),
      signal,
    });
    if (res.status === 429) {
      const body = await res.text().catch(() => "");
      return {
        ok: false,
        rateLimited: true,
        message: `OpenAI API rate limited (429)${body ? `: ${body.slice(0, 300)}` : ""}`,
      };
    }
    if (!res.ok) {
      throw new Error(`OpenAI API error (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };
    const inputTokens = json.usage?.prompt_tokens ?? 0;
    const outputTokens = json.usage?.completion_tokens ?? 0;
    const totalTokens =
      json.usage?.total_tokens ?? inputTokens + outputTokens;
    return {
      ok: true,
      rawText: json.choices?.[0]?.message?.content ?? "{}",
      usage: { inputTokens, outputTokens, totalTokens },
    };
  }

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: limits.maxOutputTokens,
      temperature: 0,
      messages: [{ role: "user", content: prompt }],
    }),
    signal,
  });
  if (res.status === 429) {
    const body = await res.text().catch(() => "");
    return {
      ok: false,
      rateLimited: true,
      message: `Anthropic API rate limited (429)${body ? `: ${body.slice(0, 300)}` : ""}`,
    };
  }
  if (!res.ok) {
    throw new Error(`Anthropic API error (${res.status}): ${await res.text()}`);
  }
  const json = (await res.json()) as {
    content?: Array<{ text?: string }>;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
    };
  };
  const inputTokens = json.usage?.input_tokens ?? 0;
  const outputTokens = json.usage?.output_tokens ?? 0;
  return {
    ok: true,
    rawText: json.content?.[0]?.text ?? "{}",
    usage: {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    },
  };
}

function parseAiClassificationJson(
  rawText: string,
  batchMerchants: readonly string[],
  allowedSet: ReadonlySet<string>,
): Record<string, string> {
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();

  const parsed = JSON.parse(cleaned) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const merchant of batchMerchants) {
    const val = parsed[merchant];
    if (typeof val === "string" && allowedSet.has(val)) {
      out[merchant] = val;
    }
  }
  return out;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Safe batched AI classification with hard request/token limits, request pacing,
 * timeout enforcement, token accounting, per-batch persistence hooks, and immediate
 * stop on HTTP 429 (no retry loop).
 */
export async function classifyMerchantsWithAiBatched(
  merchants: readonly string[],
  allowedCategoryKeys: readonly string[],
  config: AiClassifierConfig,
  limits: Partial<AiClassifyLimits> = {},
  hooks: AiClassifyHooks = {},
): Promise<AiBatchedClassifyResult> {
  const lim = normalizeAiClassifyLimits(limits);
  const unique = [...new Set(merchants)];
  const totalUnique = unique.length;

  if (totalUnique === 0) {
    return {
      classifications: {},
      requestsMade: 0,
      batchesCompleted: 0,
      merchantsSent: 0,
      merchantsClassified: 0,
      merchantsSkipped: 0,
      stoppedReason: "completed",
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    };
  }

  const cappedByMerchants = Math.min(totalUnique, lim.maxMerchants);
  const maxDeliverable = Math.min(
    cappedByMerchants,
    lim.batchSize * lim.maxRequests,
  );
  const toSend = unique.slice(0, maxDeliverable);
  const batches = chunkMerchants(toSend, lim.batchSize);
  const allowedSet = new Set(allowedCategoryKeys);
  const sleepFn = hooks.sleep ?? defaultSleep;

  const classifications: Record<string, string> = {};
  const usage: AiTokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  let requestsMade = 0;
  let batchesCompleted = 0;
  let merchantsSent = 0;
  let rateLimited = false;
  let rateLimitMessage: string | undefined;

  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i]!;
    if (i > 0 && lim.delayMs > 0) {
      await sleepFn(lim.delayMs);
    }

    await hooks.onBatchStart?.({
      batchIndex: i,
      totalBatches: batches.length,
      merchants: batch,
    });

    const prompt = buildClassifyPrompt(batch, allowedCategoryKeys);
    requestsMade++;
    const response = await callAiProviderBatch(prompt, config, lim);

    if (!response.ok) {
      rateLimited = true;
      rateLimitMessage = response.message;
      break;
    }

    const batchClassifications = parseAiClassificationJson(
      response.rawText,
      batch,
      allowedSet,
    );

    Object.assign(classifications, batchClassifications);
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    usage.totalTokens += response.usage.totalTokens;
    batchesCompleted++;
    merchantsSent += batch.length;

    await hooks.onBatchComplete?.({
      batchIndex: i,
      totalBatches: batches.length,
      merchantsSent: batch,
      classifications: batchClassifications,
      usage: response.usage,
    });
  }

  const stoppedReason: AiStoppedReason = rateLimited
    ? "rate_limited"
    : cappedByMerchants > lim.batchSize * lim.maxRequests
      ? "max_requests"
      : "completed";

  return {
    classifications,
    requestsMade,
    batchesCompleted,
    merchantsSent,
    merchantsClassified: Object.keys(classifications).length,
    merchantsSkipped: totalUnique - merchantsSent,
    stoppedReason,
    ...(rateLimitMessage ? { rateLimitMessage } : {}),
    usage,
  };
}

/**
 * Optional model-agnostic AI fallback for deduplicated unknown merchants (ADR-0003).
 * Never performs arithmetic — strictly maps merchant strings to allowed category keys.
 */
export async function classifyMerchantsWithAi(
  merchants: string[],
  allowedCategoryKeys: string[],
  config: AiClassifierConfig,
): Promise<Record<string, string>> {
  const result = await classifyMerchantsWithAiBatched(
    merchants,
    allowedCategoryKeys,
    config,
    {
      maxMerchants: 60,
      batchSize: 60,
      maxRequests: 1,
      maxOutputTokens: DEFAULT_AI_LIMITS.maxOutputTokens,
      delayMs: 0,
      timeoutMs: DEFAULT_AI_LIMITS.timeoutMs,
    },
  );
  if (result.stoppedReason === "rate_limited") {
    throw new Error(result.rateLimitMessage ?? "AI provider rate limited (429)");
  }
  return result.classifications;
}
