import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../cli/index.js";
import {
  DEFAULT_AI_LIMITS,
  DEFAULT_AI_MODELS,
  classifyMerchantsWithAi,
  classifyMerchantsWithAiBatched,
  clearAiConfig,
  estimateAiCategorization,
  inspectAiConfig,
  loadAiConfig,
  readAiConfigFromEnv,
  resolveAiClassifyLimits,
  resolveAiConfigPath,
  saveAiConfig,
} from "../core/index.js";
import { TrankiDatabase } from "../db/database.js";

describe("Encrypted AI config (AES-256-GCM)", () => {
  it("encrypts API key at rest (0600), never stores plaintext, supports env override without decrypting, and clears cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "tranki-ai-cfg-"));
    const cfgPath = join(dir, "ai-config.json");
    const secretKey = "AIzaSy-super-secret-test-key-12345";

    try {
      expect(resolveAiConfigPath({ TRANKI_AI_CONFIG_PATH: cfgPath })).toBe(
        cfgPath,
      );
      expect(DEFAULT_AI_MODELS.google).toBe("gemini-3.5-flash-lite");

      saveAiConfig(
        {
          provider: "google",
          model: "gemini-3.5-flash-lite",
          apiKey: secretKey,
        },
        cfgPath,
        {},
      );

      // File and master key must both be 0600
      expect(statSync(cfgPath).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, ".master.key")).mode & 0o777).toBe(0o600);

      // Plaintext API key must NEVER appear on disk
      const rawDisk = readFileSync(cfgPath, "utf8");
      expect(rawDisk).not.toContain(secretKey);
      const parsedDisk = JSON.parse(rawDisk) as Record<string, unknown>;
      expect(parsedDisk.apiKey).toBeUndefined();
      expect(parsedDisk.provider).toBe("google");
      expect(parsedDisk.model).toBe("gemini-3.5-flash-lite");
      expect(parsedDisk.apiKeyEncrypted).toMatchObject({
        v: 1,
        alg: "aes-256-gcm",
        kdf: "keyfile",
      });

      // Inspect never returns the key and identifies encrypted_file source
      const statusFile = inspectAiConfig(cfgPath, {});
      expect(statusFile).toMatchObject({
        configured: true,
        provider: "google",
        model: "gemini-3.5-flash-lite",
        source: "encrypted_file",
        fileExists: true,
        hasEncryptedKeyInFile: true,
      });
      expect(JSON.stringify(statusFile)).not.toContain(secretKey);

      // Load decrypts stored key
      const loaded = loadAiConfig(cfgPath, {});
      expect(loaded).toEqual({
        provider: "google",
        model: "gemini-3.5-flash-lite",
        apiKey: secretKey,
        source: "encrypted_file",
      });

      // Env var takes precedence over file AND skips decrypting stored file
      rmSync(join(dir, ".master.key"));
      const overridden = loadAiConfig(cfgPath, {
        GEMINI_API_KEY: "env-gemini-key-override",
        AI_MODEL: "gemini-2.5-pro",
      });
      expect(overridden).toEqual({
        provider: "google",
        model: "gemini-2.5-pro",
        apiKey: "env-gemini-key-override",
        source: "env",
        envKeyVar: "GEMINI_API_KEY",
      });

      const statusEnv = inspectAiConfig(cfgPath, {
        GEMINI_API_KEY: "env-gemini-key-override",
      });
      expect(statusEnv.source).toBe("env");
      expect(statusEnv.envKeyVar).toBe("GEMINI_API_KEY");

      // Provider switch via env uses that provider's default model and env key
      const openAiOverride = loadAiConfig(cfgPath, {
        AI_PROVIDER: "openai",
        OPENAI_API_KEY: "sk-test-openai",
      });
      expect(openAiOverride).toEqual({
        provider: "openai",
        model: "gpt-4o-mini",
        apiKey: "sk-test-openai",
        source: "env",
        envKeyVar: "OPENAI_API_KEY",
      });

      // Clear deletes config file and returns boolean
      expect(clearAiConfig(cfgPath)).toBe(true);
      expect(clearAiConfig(cfgPath)).toBe(false);
      expect(loadAiConfig(cfgPath, {})).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses gemini-3.5-flash-lite as default Google model in readAiConfigFromEnv and reads env limits", () => {
    const cfg = readAiConfigFromEnv({
      GOOGLE_GENERATIVE_AI_API_KEY: "goog-key-1",
    });
    expect(cfg).toEqual({
      provider: "google",
      model: "gemini-3.5-flash-lite",
      apiKey: "goog-key-1",
    });

    const limits = resolveAiClassifyLimits(
      { maxRequests: 3 },
      {
        AI_MAX_MERCHANTS: "120",
        AI_BATCH_SIZE: "40",
        AI_MAX_REQUESTS: "2",
        AI_MAX_OUTPUT_TOKENS: "1024",
        AI_DELAY_MS: "250",
        AI_TIMEOUT_MS: "15000",
      },
    );
    expect(limits).toEqual({
      maxMerchants: 120,
      batchSize: 40,
      maxRequests: 3, // explicit override beats env
      maxOutputTokens: 1024,
      delayMs: 250,
      timeoutMs: 15000,
    });
  });
});

describe("estimateAiCategorization", () => {
  it("calculates deduplicated counts, batching, caps, and token estimates accurately", () => {
    const merchants = [
      ...Array.from({ length: 80 }, (_, i) => `MERCHANT_${String(i + 1).padStart(3, "0")}`),
      "MERCHANT_001", // duplicate
      "MERCHANT_002", // duplicate
    ];
    const cats = ["groceries", "dining", "transport", "shopping", "utilities"];

    // With default limits: maxMerchants=60, batchSize=50, maxRequests=1 => 50 sent, 30 skipped, 1 batch
    const estDefault = estimateAiCategorization(merchants, cats);
    expect(estDefault.totalUniqueMerchants).toBe(80);
    expect(estDefault.merchantsToSend).toBe(50);
    expect(estDefault.merchantsSkipped).toBe(30);
    expect(estDefault.plannedBatches).toBe(1);
    expect(estDefault.plannedRequests).toBe(1);
    expect(estDefault.estimatedInputTokens).toBeGreaterThan(0);
    expect(estDefault.estimatedOutputTokens).toBeGreaterThan(0);
    expect(estDefault.estimatedOutputTokens).toBeLessThanOrEqual(
      DEFAULT_AI_LIMITS.maxOutputTokens,
    );

    // With maxMerchants=60, batchSize=25, maxRequests=3 => 60 sent, 20 skipped, 3 batches (25+25+10)
    const estMulti = estimateAiCategorization(merchants, cats, {
      maxMerchants: 60,
      batchSize: 25,
      maxRequests: 3,
      maxOutputTokens: 512,
    });
    expect(estMulti.totalUniqueMerchants).toBe(80);
    expect(estMulti.merchantsToSend).toBe(60);
    expect(estMulti.merchantsSkipped).toBe(20);
    expect(estMulti.plannedBatches).toBe(3);
    expect(estMulti.plannedRequests).toBe(3);
    expect(estMulti.estimatedOutputTokens).toBeLessThanOrEqual(512 * 3);

    // Empty input returns all zeros
    expect(estimateAiCategorization([], cats)).toEqual({
      totalUniqueMerchants: 0,
      merchantsToSend: 0,
      merchantsSkipped: 0,
      plannedBatches: 0,
      plannedRequests: 0,
      estimatedInputTokens: 0,
      estimatedOutputTokens: 0,
    });
  });
});

describe("classifyMerchantsWithAiBatched", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("batches requests, enforces maxRequests cap, paces between requests only, keeps Google key in header (not URL), sends maxOutputTokens, and aggregates token usage", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const sleepCalls: number[] = [];
    const batchCallbacks: number[] = [];

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      const idx = calls.length;
      if (idx === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        M1: "groceries",
                        M2: "dining",
                      }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: {
              promptTokenCount: 120,
              candidatesTokenCount: 30,
              totalTokenCount: 150,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      M3: "transport",
                      M4: "invalid_category_ignored",
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 110,
            candidatesTokenCount: 25,
            totalTokenCount: 135,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const apiKey = "secret-google-key-xyz";
    const result = await classifyMerchantsWithAiBatched(
      ["M1", "M2", "M3", "M4", "M5", "M6"],
      ["groceries", "dining", "transport"],
      {
        provider: "google",
        model: "gemini-3.5-flash-lite",
        apiKey,
      },
      {
        maxMerchants: 6,
        batchSize: 2,
        maxRequests: 2,
        maxOutputTokens: 777,
        delayMs: 500,
        timeoutMs: 12_000,
      },
      {
        onBatchComplete: (b) => {
          batchCallbacks.push(b.batchIndex);
        },
        sleep: async (ms) => {
          sleepCalls.push(ms);
        },
      },
    );

    expect(calls).toHaveLength(2);
    // Sleep ONLY between batch 0 and batch 1, never after the last batch
    expect(sleepCalls).toEqual([500]);
    expect(batchCallbacks).toEqual([0, 1]);

    for (const call of calls) {
      // Key strictly in x-goog-api-key header, NEVER in URL
      expect(call.url).toContain("gemini-3.5-flash-lite:generateContent");
      expect(call.url).not.toContain(apiKey);
      expect(call.url).not.toContain("key=");
      expect((call.init.headers as Record<string, string>)["x-goog-api-key"]).toBe(
        apiKey,
      );
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
      const body = JSON.parse(String(call.init.body)) as {
        generationConfig: { maxOutputTokens: number };
      };
      expect(body.generationConfig.maxOutputTokens).toBe(777);
    }

    expect(result).toEqual({
      classifications: {
        M1: "groceries",
        M2: "dining",
        M3: "transport",
      },
      requestsMade: 2,
      batchesCompleted: 2,
      merchantsSent: 4,
      merchantsClassified: 3,
      merchantsSkipped: 2,
      stoppedReason: "max_requests",
      usage: {
        inputTokens: 230,
        outputTokens: 55,
        totalTokens: 285,
      },
    });
  });

  it("sends max_tokens for OpenAI and Anthropic and aggregates their usage formats", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      requests.push({ url, body, headers });

      if (url.includes("openai.com")) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ SHOP_A: "shopping" }) } }],
            usage: { prompt_tokens: 90, completion_tokens: 15, total_tokens: 105 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          content: [{ text: JSON.stringify({ SHOP_B: "dining" }) }],
          usage: { input_tokens: 80, output_tokens: 20 },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const openAiRes = await classifyMerchantsWithAiBatched(
      ["SHOP_A"],
      ["shopping", "dining"],
      { provider: "openai", model: "gpt-4o-mini", apiKey: "sk-openai-1" },
      { maxOutputTokens: 600, delayMs: 0 },
    );
    expect(openAiRes.classifications).toEqual({ SHOP_A: "shopping" });
    expect(openAiRes.usage).toEqual({
      inputTokens: 90,
      outputTokens: 15,
      totalTokens: 105,
    });
    expect(requests[0]!.body.max_tokens).toBe(600);
    expect(requests[0]!.headers.Authorization).toBe("Bearer sk-openai-1");

    const anthropicRes = await classifyMerchantsWithAiBatched(
      ["SHOP_B"],
      ["shopping", "dining"],
      { provider: "anthropic", model: "claude-3-5-haiku-latest", apiKey: "sk-ant-1" },
      { maxOutputTokens: 900, delayMs: 0 },
    );
    expect(anthropicRes.classifications).toEqual({ SHOP_B: "dining" });
    expect(anthropicRes.usage).toEqual({
      inputTokens: 80,
      outputTokens: 20,
      totalTokens: 100,
    });
    expect(requests[1]!.body.max_tokens).toBe(900);
    expect(requests[1]!.headers["x-api-key"]).toBe("sk-ant-1");

    // Backwards-compatible single-call wrapper works as well
    const legacy = await classifyMerchantsWithAi(
      ["SHOP_A"],
      ["shopping", "dining"],
      { provider: "openai", model: "gpt-4o-mini", apiKey: "sk-openai-1" },
    );
    expect(legacy).toEqual({ SHOP_A: "shopping" });
  });

  it("stops IMMEDIATELY on HTTP 429 with NO retry loop while preserving earlier batch classifications", async () => {
    let callCount = 0;
    const completedBatches: Array<Record<string, string>> = [];

    const fetchMock = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify({ M1: "groceries", M2: "dining" }) }],
                },
              },
            ],
            usageMetadata: {
              promptTokenCount: 100,
              candidatesTokenCount: 20,
              totalTokenCount: 120,
            },
          }),
          { status: 200 },
        );
      }
      return new Response("RESOURCE_EXHAUSTED: quota exceeded", { status: 429 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await classifyMerchantsWithAiBatched(
      ["M1", "M2", "M3", "M4", "M5", "M6"],
      ["groceries", "dining", "transport"],
      { provider: "google", model: "gemini-3.5-flash-lite", apiKey: "test-key" },
      { maxMerchants: 6, batchSize: 2, maxRequests: 3, delayMs: 0 },
      {
        onBatchComplete: (b) => {
          completedBatches.push(b.classifications);
        },
      },
    );

    // Must stop immediately on 429: only 2 fetch calls total (batch 1 succeeded, batch 2 got 429, batch 3 NEVER attempted, NO retries)
    expect(callCount).toBe(2);
    expect(completedBatches).toEqual([{ M1: "groceries", M2: "dining" }]);
    expect(result.stoppedReason).toBe("rate_limited");
    expect(result.rateLimitMessage).toContain("429");
    expect(result.classifications).toEqual({ M1: "groceries", M2: "dining" });
    expect(result.requestsMade).toBe(2);
    expect(result.batchesCompleted).toBe(1);
    expect(result.merchantsSent).toBe(2);
    expect(result.merchantsClassified).toBe(2);
    expect(result.merchantsSkipped).toBe(4);
    expect(result.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
    });
  });
});

describe("CLI integration: tranki ai & tranki categorize --ai", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    vi.restoreAllMocks();
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  });

  it("supports tranki ai status/clear and tranki categorize --ai --dry-run and incremental persistence on 429", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tranki-ai-cli-"));
    const dbPath = join(dir, "tranki.db");
    const aiCfgPath = join(dir, "ai-config.json");
    const secretKey = "cli-secret-api-key-999";

    try {
      process.env.TRANKI_AI_CONFIG_PATH = aiCfgPath;
      delete process.env.AI_PROVIDER;
      delete process.env.AI_MODEL;
      delete process.env.AI_API_KEY;
      delete process.env.GEMINI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.OPENAI_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;

      // Seed DB with unknown merchants across 2 months
      const db = new TrankiDatabase(dbPath);
      const acc = db.createAccount({
        name: "CMR",
        bankCode: "banco-falabella",
        kind: "credit_card",
      });
      db.addManualTransaction({
        accountId: acc.id,
        occurredOn: "2026-11-05",
        rawDescription: "PANADERIA DON PEPE",
        normalizedMerchant: "PANADERIA DON PEPE",
        direction: "debit",
        amount: 25_000,
      });
      db.addManualTransaction({
        accountId: acc.id,
        occurredOn: "2026-11-10",
        rawDescription: "FERRETERIA EL CLAVO",
        normalizedMerchant: "FERRETERIA EL CLAVO",
        direction: "debit",
        amount: 18_000,
      });
      db.addManualTransaction({
        accountId: acc.id,
        occurredOn: "2026-11-12",
        rawDescription: "KIOSCO CHICO",
        normalizedMerchant: "KIOSCO CHICO",
        direction: "debit",
        amount: 2_000,
      });
      db.addManualTransaction({
        accountId: acc.id,
        occurredOn: "2026-10-15",
        rawDescription: "TIENDA OCTUBRE",
        normalizedMerchant: "TIENDA OCTUBRE",
        direction: "debit",
        amount: 40_000,
      });
      db.close();

      // Save encrypted AI config
      saveAiConfig(
        {
          provider: "google",
          model: "gemini-3.5-flash-lite",
          apiKey: secretKey,
        },
        aiCfgPath,
      );

      // 1) tranki ai status --json must report encrypted file and NEVER expose the key
      const logs: string[] = [];
      vi.spyOn(console, "log").mockImplementation((...args) => {
        logs.push(args.map(String).join(" "));
      });

      expect(await runCli(["ai", "status", "--db", dbPath, "--json"])).toBe(0);
      const statusOut = logs.join("\n");
      expect(statusOut).not.toContain(secretKey);
      const statusJson = JSON.parse(statusOut) as Record<string, unknown>;
      expect(statusJson.configured).toBe(true);
      expect(statusJson.provider).toBe("google");
      expect(statusJson.model).toBe("gemini-3.5-flash-lite");
      expect(statusJson.source).toBe("encrypted_file");
      expect(String(statusJson.keyStatus)).toContain("AES-256-GCM");

      // 2) tranki categorize --ai --dry-run with --month and --min-amount makes zero fetch calls
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      logs.length = 0;

      expect(
        await runCli([
          "categorize",
          "--ai",
          "--dry-run",
          "--month",
          "2026-11",
          "--min-amount",
          "10k",
          "--batch-size",
          "1",
          "--max-requests",
          "2",
          "--db",
          dbPath,
          "--json",
        ]),
      ).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();

      const dryJson = JSON.parse(logs.join("\n")) as {
        dryRun: boolean;
        estimate: {
          totalUniqueMerchants: number;
          merchantsToSend: number;
          plannedBatches: number;
          plannedRequests: number;
        };
        sampleMerchants: Array<{ merchant: string }>;
      };
      expect(dryJson.dryRun).toBe(true);
      expect(dryJson.estimate.totalUniqueMerchants).toBe(2); // PANADERIA + FERRETERIA (KIOSCO < 10k, TIENDA OCTUBRE outside 2026-11)
      expect(dryJson.estimate.merchantsToSend).toBe(2);
      expect(dryJson.estimate.plannedBatches).toBe(2);
      expect(dryJson.sampleMerchants.map((m) => m.merchant)).toEqual([
        "PANADERIA DON PEPE",
        "FERRETERIA EL CLAVO",
      ]);

      // 3) Live run with batchSize=1, maxRequests=2 where batch 1 succeeds and batch 2 gets 429:
      //    batch 1 MUST be persisted in SQLite even though batch 2 rate-limited!
      let liveCalls = 0;
      fetchMock.mockImplementation(async () => {
        liveCalls++;
        if (liveCalls === 1) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [{ text: JSON.stringify({ "PANADERIA DON PEPE": "groceries" }) }],
                  },
                },
              ],
              usageMetadata: {
                promptTokenCount: 50,
                candidatesTokenCount: 10,
                totalTokenCount: 60,
              },
            }),
            { status: 200 },
          );
        }
        return new Response("Too Many Requests", { status: 429 });
      });

      logs.length = 0;
      expect(
        await runCli([
          "categorize",
          "--ai",
          "--month",
          "2026-11",
          "--min-amount",
          "10k",
          "--batch-size",
          "1",
          "--max-requests",
          "2",
          "--delay",
          "0",
          "--db",
          dbPath,
          "--json",
        ]),
      ).toBe(0);

      expect(liveCalls).toBe(2);
      const liveJson = JSON.parse(logs.join("\n")) as {
        stoppedReason: string;
        merchantsClassified: number;
        transactionsUpdated: number;
        remainingMerchants: number;
        requestsMade: number;
        usage: { totalTokens: number };
      };
      expect(liveJson.stoppedReason).toBe("rate_limited");
      expect(liveJson.merchantsClassified).toBe(1);
      expect(liveJson.transactionsUpdated).toBe(1);
      expect(liveJson.remainingMerchants).toBe(1);
      expect(liveJson.requestsMade).toBe(2);
      expect(liveJson.usage.totalTokens).toBe(60);

      // Verify SQLite DB actually persisted batch 1 with source="ai_fallback"
      const verifyDb = new TrankiDatabase(dbPath);
      const txs = verifyDb.listTransactions({ month: "2026-11" });
      const panaderia = txs.find((t) => t.normalizedMerchant === "PANADERIA DON PEPE");
      const ferreteria = txs.find((t) => t.normalizedMerchant === "FERRETERIA EL CLAVO");
      expect(panaderia?.categoryKey).toBe("groceries");
      expect(panaderia?.categorySource).toBe("ai_fallback");
      expect(ferreteria?.categoryKey).toBeNull();
      verifyDb.close();

      // 4) tranki ai review lists AI-classified merchants grouped by total CLP
      logs.length = 0;
      expect(
        await runCli(["ai", "review", "--month", "2026-11", "--db", dbPath, "--json"]),
      ).toBe(0);
      const reviewJson = JSON.parse(logs.join("\n")) as {
        totalMerchants: number;
        totalTransactions: number;
        merchants: Array<{ merchant: string; categoryKey: string; txCount: number; totalAmount: number }>;
      };
      expect(reviewJson.totalMerchants).toBe(1);
      expect(reviewJson.totalTransactions).toBe(1);
      expect(reviewJson.merchants[0]).toMatchObject({
        merchant: "PANADERIA DON PEPE",
        categoryKey: "groceries",
        txCount: 1,
        totalAmount: 25_000,
      });

      // 5) tranki tx --source ai filters strictly to ai_fallback transactions
      logs.length = 0;
      expect(
        await runCli(["tx", "--source", "ai", "--db", dbPath, "--json"]),
      ).toBe(0);
      const aiOnlyTxs = JSON.parse(logs.join("\n")) as Array<{
        normalizedMerchant: string;
        categorySource: string;
      }>;
      expect(aiOnlyTxs).toHaveLength(1);
      expect(aiOnlyTxs[0]).toMatchObject({
        normalizedMerchant: "PANADERIA DON PEPE",
        categorySource: "ai_fallback",
      });

      // 6) Non-JSON `tranki categorize --ai` prints applied Merchant → Category table
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify({ "FERRETERIA EL CLAVO": "shopping" }) }],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10, totalTokenCount: 50 },
          }),
          { status: 200 },
        ),
      );
      logs.length = 0;
      expect(
        await runCli([
          "categorize",
          "--ai",
          "--month",
          "2026-11",
          "--min-amount",
          "10k",
          "--limit",
          "10",
          "--db",
          dbPath,
          "--en",
        ]),
      ).toBe(0);
      const humanOutput = logs.join("\n");
      expect(humanOutput).toContain("Applied AI Classifications (1)");
      expect(humanOutput).toContain("FERRETERIA EL CLAVO");
      expect(humanOutput).toContain("tranki ai review");

      // 7) tranki ai clear removes saved file
      logs.length = 0;
      expect(await runCli(["ai", "clear", "--db", dbPath, "--json"])).toBe(0);
      expect(JSON.parse(logs.join("\n"))).toMatchObject({ removed: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
