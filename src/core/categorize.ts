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

export interface AiClassifierConfig {
  provider: AiProviderName;
  model: string;
  apiKey: string;
}

export function readAiConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): AiClassifierConfig | undefined {
  const rawProvider = (env.AI_PROVIDER ?? "google").toLowerCase();
  if (
    rawProvider !== "google" &&
    rawProvider !== "openai" &&
    rawProvider !== "anthropic"
  ) {
    throw new Error(`Unsupported AI_PROVIDER: "${rawProvider}"`);
  }

  const apiKey =
    env.AI_API_KEY ??
    (rawProvider === "google"
      ? env.GEMINI_API_KEY ?? env.GOOGLE_GENERATIVE_AI_API_KEY
      : rawProvider === "openai"
        ? env.OPENAI_API_KEY
        : env.ANTHROPIC_API_KEY);

  if (!apiKey) return undefined;

  const defaultModel =
    rawProvider === "google"
      ? "gemini-2.5-flash"
      : rawProvider === "openai"
        ? "gpt-4o-mini"
        : "claude-3-5-haiku-latest";

  return {
    provider: rawProvider,
    model: env.AI_MODEL ?? defaultModel,
    apiKey,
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
  const unique = [...new Set(merchants)].slice(0, 60);
  if (unique.length === 0) return {};

  const prompt = [
    "Classify each Chilean bank merchant description into exactly ONE category key from the allowed list.",
    `Allowed category keys: ${allowedCategoryKeys.join(", ")}`,
    'Return ONLY a valid JSON object mapping each exact merchant string to its category key (no markdown, no explanation).',
    "Merchants:",
    JSON.stringify(unique),
  ].join("\n");

  let rawText = "";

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
        generationConfig: { responseMimeType: "application/json", temperature: 0 },
      }),
    });
    if (!res.ok) {
      throw new Error(`Gemini API error (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    rawText = json.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
  } else if (config.provider === "openai") {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!res.ok) {
      throw new Error(`OpenAI API error (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    rawText = json.choices?.[0]?.message?.content ?? "{}";
  } else {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": config.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: 1024,
        temperature: 0,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!res.ok) {
      throw new Error(`Anthropic API error (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      content?: Array<{ text?: string }>;
    };
    rawText = json.content?.[0]?.text ?? "{}";
  }

  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();

  const parsed = JSON.parse(cleaned) as Record<string, unknown>;
  const allowedSet = new Set(allowedCategoryKeys);
  const out: Record<string, string> = {};
  for (const merchant of unique) {
    const val = parsed[merchant];
    if (typeof val === "string" && allowedSet.has(val)) {
      out[merchant] = val;
    }
  }
  return out;
}
