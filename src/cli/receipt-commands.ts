import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  currentMonthKey,
  formatClp,
  normalizeMonth,
  parseClpAmount,
} from "../core/chilean.js";
import type { TransactionRecord } from "../core/types.js";
import {
  ImapReceiptFinder,
  loadEmailConfig,
  matchBroadMerchant,
  normalizeAppPassword,
} from "../email/index.js";
import {
  getBoolFlag,
  getStringFlag,
  type ParsedArgs,
} from "./args.js";
import type { CliContext } from "./commands.js";
import {
  c,
  promptHidden,
  promptLine,
  renderBanner,
  renderSection,
  renderTable,
} from "./ui.js";

function fmt(amount: number, locale: "es" | "en"): string {
  return formatClp(amount, locale);
}

/**
 * Parses inline split spec like:
 * - "groceries=95000"
 * - "groceries=95k:Comida semanal"
 * - "groceries=rest"
 * - "x=65000:Tostadora mudanza" (excluded one-off split!)
 */
export function parseInlineSplitSpecs(
  specs: readonly string[],
  totalAmount: number,
  validCategoryKeys: ReadonlySet<string>,
): Array<{
  description: string;
  amount: number;
  categoryKey: string | null;
  excludedFromBudget: boolean;
  excludeReason: string | null;
}> {
  const parsed: Array<{
    description: string;
    amount: number | "rest";
    categoryKey: string | null;
    excludedFromBudget: boolean;
    excludeReason: string | null;
  }> = [];

  for (const spec of specs) {
    const eqIdx = spec.indexOf("=");
    if (eqIdx <= 0) {
      throw new Error(
        `Invalid split spec "${spec}". Expected category=amount[:description] (e.g. groceries=80k or x=45k:Mudanza or other=rest).`,
      );
    }
    const rawCat = spec.slice(0, eqIdx).trim().toLowerCase();
    const restPart = spec.slice(eqIdx + 1).trim();
    const colonIdx = restPart.indexOf(":");
    const rawAmt = (colonIdx >= 0 ? restPart.slice(0, colonIdx) : restPart).trim();
    const desc = (colonIdx >= 0 ? restPart.slice(colonIdx + 1) : "").trim();

    const isExclude = rawCat === "x" || rawCat === "exclude" || rawCat === "excluded";
    const categoryKey = isExclude ? null : rawCat;
    if (categoryKey && !validCategoryKeys.has(categoryKey)) {
      throw new Error(
        `Unknown category "${categoryKey}". Run \`tranki categories\` to see available keys or \`tranki categories add\` to create one.`,
      );
    }

    const amount: number | "rest" =
      rawAmt.toLowerCase() === "rest" || rawAmt.toLowerCase() === "all"
        ? "rest"
        : Math.abs(parseClpAmount(rawAmt));

    parsed.push({
      description: desc || (isExclude ? "Excluido / Extraordinario" : categoryKey!),
      amount,
      categoryKey,
      excludedFromBudget: isExclude,
      excludeReason: isExclude ? (desc || "One-off split") : null,
    });
  }

  const restCount = parsed.filter((p) => p.amount === "rest").length;
  if (restCount > 1) {
    throw new Error('Only one split item may use "=rest".');
  }

  const fixedSum = parsed.reduce(
    (s, p) => s + (typeof p.amount === "number" ? p.amount : 0),
    0,
  );
  const remainder = totalAmount - fixedSum;

  return parsed.map((p) => {
    const amt = p.amount === "rest" ? remainder : p.amount;
    if (amt <= 0) {
      throw new Error(
        `Calculated split amount (${amt}) must be positive (parent total is ${totalAmount}).`,
      );
    }
    return {
      description: p.description,
      amount: amt,
      categoryKey: p.categoryKey,
      excludedFromBudget: p.excludedFromBudget,
      excludeReason: p.excludeReason,
    };
  });
}

export async function cmdTxSplit(
  ctx: CliContext,
  txIdOrPrefix: string,
  specs: string[],
): Promise<void> {
  const tx = ctx.db.findTransactionByPrefix(txIdOrPrefix);
  if (!tx) throw new Error(`Transaction "${txIdOrPrefix}" not found.`);

  const validCats = new Set(ctx.db.listCategories().map((cat) => cat.key));

  // Mode A: Inline split specs
  if (specs.length > 0) {
    const splits = parseInlineSplitSpecs(specs, tx.amount, validCats);
    const saved = ctx.db.setTransactionSplits(tx.id, splits);
    if (ctx.json) {
      console.log(JSON.stringify({ transaction: tx, splits: saved }, null, 2));
      return;
    }
    console.log(
      c.green(
        `✓ Split ${tx.id.slice(0, 8)} (${tx.rawDescription} · ${fmt(tx.amount, ctx.locale)}) into ${saved.length} items:`,
      ),
    );
    for (const s of saved) {
      const tag = s.excludedFromBudget
        ? c.magenta(`◇ excluded${s.excludeReason ? ` (${s.excludeReason})` : ""}`)
        : c.cyan(s.categoryKey ?? "uncategorized");
      console.log(`  • ${fmt(s.amount, ctx.locale).padStart(10)}  ${tag}  ${c.dim(s.description)}`);
    }
    return;
  }

  // Mode B: Interactive splitter
  console.log(
    renderBanner(
      `Split Transaction · ${tx.id.slice(0, 8)}`,
      `${tx.occurredOn} · ${tx.rawDescription} · Total: ${fmt(tx.amount, ctx.locale)}`,
    ),
  );
  console.log(
    c.dim(
      "Enter each split item until $0 remains. Type `rest` for the remaining CLP, or `x` as category to exclude an item from regular budgets.\n",
    ),
  );

  const items: Array<{
    description: string;
    amount: number;
    categoryKey: string | null;
    excludedFromBudget: boolean;
    excludeReason: string | null;
  }> = [];

  let remaining = tx.amount;
  while (remaining > 0) {
    console.log(c.bold(`Remaining to allocate: ${fmt(remaining, ctx.locale)}`));
    const amtAns = await promptLine("  Amount CLP (or `rest` / `q` to cancel): ");
    if (!amtAns || amtAns.toLowerCase() === "q") {
      console.log(c.yellow("Split cancelled."));
      return;
    }
    const amount =
      amtAns.toLowerCase() === "rest" || amtAns.toLowerCase() === "all"
        ? remaining
        : Math.abs(parseClpAmount(amtAns));
    if (amount <= 0 || amount > remaining) {
      console.log(
        c.red(`  Amount must be between $1 and ${fmt(remaining, ctx.locale)}.`),
      );
      continue;
    }

    const descAns = await promptLine("  Item description (optional): ");
    const catAns = await promptLine(
      "  Category key (e.g. groceries, pets, shopping, or `x` to exclude one-off): ",
    );
    const catLower = catAns.trim().toLowerCase();
    const isExclude = catLower === "x" || catLower === "exclude";

    if (!isExclude && !validCats.has(catLower)) {
      console.log(
        c.yellow(
          `  Unknown category "${catLower}". Valid: ${[...validCats].join(", ")}`,
        ),
      );
      continue;
    }

    items.push({
      description: descAns || (isExclude ? "Extraordinario" : catLower),
      amount,
      categoryKey: isExclude ? null : catLower,
      excludedFromBudget: isExclude,
      excludeReason: isExclude ? (descAns || "One-off split") : null,
    });
    remaining -= amount;
  }

  const saved = ctx.db.setTransactionSplits(tx.id, items);
  console.log(
    c.green(`\n✓ Saved ${saved.length} split items totaling ${fmt(tx.amount, ctx.locale)}.`),
  );
}

// ============================================================================
// RECEIPTS / BOLETAS ENRICHMENT FROM GMAIL
// ============================================================================

export async function cmdReceipts(
  ctx: CliContext,
  args: ParsedArgs,
): Promise<void> {
  const cfg = loadEmailConfig();
  if (!cfg) {
    throw new Error(
      `Email sync is not configured yet. Run \`tranki email setup\` first so Tranki can search your receipts in Gmail.`,
    );
  }
  if (!cfg.pass) {
    if (!process.stdin.isTTY) {
      throw new Error("Set TRANKI_EMAIL_PASS or save your App Password via `tranki email setup`.");
    }
    const raw = await promptHidden(`App Password for ${cfg.user}: `);
    cfg.pass = normalizeAppPassword(raw, cfg.host);
  }

  const dryRun = getBoolFlag(args.flags, "dry-run");
  const autoApply = getBoolFlag(args.flags, "auto");
  const merchantFilter = getStringFlag(args.flags, "merchant");
  const limitRaw = getStringFlag(args.flags, "limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 25;

  const pdfPasswords: string[] = [];
  const pwdFlag = getStringFlag(args.flags, "password");
  if (pwdFlag) pdfPasswords.push(pwdFlag);
  const pwdFile = getStringFlag(args.flags, "password-file");
  if (pwdFile) {
    const lines = readFileSync(resolve(pwdFile), "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("#"));
    pdfPasswords.push(...lines);
  }

  // Determine target transactions: either a specific txId or broad-merchant txs in a month
  const arg1 = args.positionals[1];
  let targets: TransactionRecord[] = [];
  let scopeLabel = "";

  if (arg1 && !/^\d{4}-\d{1,2}$/.test(arg1)) {
    const single = ctx.db.findTransactionByPrefix(arg1);
    if (!single) {
      throw new Error(`Transaction "${arg1}" not found (or pass a month like 2026-11).`);
    }
    targets = [single];
    scopeLabel = `tx ${single.id.slice(0, 8)}`;
  } else {
    const month = arg1
      ? normalizeMonth(arg1)
      : getStringFlag(args.flags, "month")
        ? normalizeMonth(getStringFlag(args.flags, "month")!)
        : (ctx.db.getDistinctMonths()[0] ?? currentMonthKey());
    scopeLabel = month;

    const monthTxs = ctx.db.listTransactions({
      month,
      direction: "debit",
      includeTransfers: false,
      includeExcluded: false,
      includeSynthetic: false,
      merchantQuery: merchantFilter,
    });

    targets = monthTxs
      .filter((tx) => (tx.splitCount ?? 0) === 0)
      .filter((tx) => (merchantFilter ? true : Boolean(matchBroadMerchant(tx))))
      .slice(0, Number.isFinite(limit) ? limit : 25);
  }

  if (targets.length === 0) {
    console.log(
      c.dim(
        `No unsplit broad-merchant transactions found for ${scopeLabel}. (Try \`tranki receipts <txId>\` or \`--merchant lider\`).`,
      ),
    );
    return;
  }

  if (!ctx.json) {
    console.log(
      renderBanner(
        `Tranki Receipt & Boleta Matcher · ${scopeLabel}`,
        `Searching ${cfg.user} (read-only) for ${targets.length} broad-merchant transaction(s)${dryRun ? " · [DRY-RUN]" : ""}`,
      ),
    );
  }

  const finder = new ImapReceiptFinder(cfg);
  const results: Array<Record<string, unknown>> = [];
  const validCats = new Set(ctx.db.listCategories().map((cat) => cat.key));

  try {
    await finder.connect();

    for (const tx of targets) {
      if (!ctx.json) {
        process.stdout.write(
          c.dim(
            `Searching receipt for ${tx.occurredOn} · ${tx.rawDescription} (${fmt(tx.amount, ctx.locale)})... `,
          ),
        );
      }

      const match = await finder.findReceiptForTransaction(tx, pdfPasswords);
      if (!match) {
        if (!ctx.json) console.log(c.dim("no email receipt found"));
        results.push({ txId: tx.id, merchant: tx.rawDescription, matched: false });
        continue;
      }

      if (!ctx.json) {
        console.log(
          c.green(
            `FOUND (${match.confidence}${match.items.length > 0 ? `, ${match.items.length} items` : ""})`,
          ),
        );
      }

      if (!dryRun) {
        ctx.db.saveTransactionReceipt({
          transactionId: tx.id,
          emailMessageId: match.emailMessageId,
          subject: match.subject,
          sender: match.sender,
          emailDate: match.emailDate,
          merchantDetail: match.merchantDetail,
          items: match.items,
          savedPdfPath: match.savedPdfPath,
        });
      }

      results.push({
        txId: tx.id,
        occurredOn: tx.occurredOn,
        merchant: tx.rawDescription,
        amount: tx.amount,
        matched: true,
        subject: match.subject,
        merchantDetail: match.merchantDetail,
        confidence: match.confidence,
        items: match.items,
        savedPdfPath: match.savedPdfPath,
      });

      if (ctx.json) continue;

      console.log(`  📧 ${c.bold(match.subject)} ${c.dim(`(${match.emailDate ?? "?"} · ${match.sender})`)}`);
      if (match.merchantDetail) {
        console.log(`  🏪 Detected store/restaurant: ${c.cyan(match.merchantDetail)}`);
      }
      if (match.savedPdfPath) {
        console.log(`  📄 Saved boleta PDF: ${c.dim(match.savedPdfPath)}`);
      }

      if (match.items.length > 0) {
        console.log(
          renderTable(
            [
              { header: "#" },
              { header: "Item", maxWidth: 38 },
              { header: "Suggested Cat." },
              { header: "Amount", align: "right" },
            ],
            match.items.map((it, idx) => [
              String(idx + 1),
              it.description,
              c.cyan(it.suggestedCategoryKey ?? "other"),
              fmt(it.amount, ctx.locale),
            ]),
          ),
        );
      } else {
        console.log(
          c.dim(
            "  (Email matched, but no itemized product table was parsed — you can still categorize or split manually.)",
          ),
        );
      }

      if (dryRun) {
        console.log("");
        continue;
      }

      const itemsSum = match.items.reduce((s, it) => s + it.amount, 0);
      const canSplit = match.items.length >= 2 && itemsSum === tx.amount;

      if (autoApply && canSplit) {
        ctx.db.setTransactionSplits(
          tx.id,
          match.items.map((it) => ({
            description: it.description,
            amount: it.amount,
            categoryKey: it.suggestedCategoryKey ?? tx.categoryKey ?? "other",
          })),
        );
        console.log(c.green(`  ✓ Auto-applied ${match.items.length} splits!\n`));
        continue;
      }

      if (!process.stdin.isTTY) {
        console.log("");
        continue;
      }

      const promptStr = canSplit
        ? "  Action ([a]ccept splits, [e]dit items, [c]ategory for all, [x]exclude one-off, [s]kip): "
        : "  Action ([c]ategory for whole tx, [m]anual split, [x]exclude one-off, [s]kip): ";
      const ans = (await promptLine(promptStr)).toLowerCase();

      if (ans === "a" && canSplit) {
        ctx.db.setTransactionSplits(
          tx.id,
          match.items.map((it) => ({
            description: it.description,
            amount: it.amount,
            categoryKey: it.suggestedCategoryKey ?? tx.categoryKey ?? "other",
          })),
        );
        console.log(c.green(`  ✓ Saved ${match.items.length} itemized splits!\n`));
      } else if (ans === "e" && canSplit) {
        const editedSplits: Array<{
          description: string;
          amount: number;
          categoryKey: string | null;
          excludedFromBudget: boolean;
          excludeReason: string | null;
        }> = [];
        for (const it of match.items) {
          const def = it.suggestedCategoryKey ?? "other";
          const catAns = (
            await promptLine(
              `    ${it.description} (${fmt(it.amount, ctx.locale)}) [${def} or x=exclude]: `,
            )
          ).trim().toLowerCase();
          if (catAns === "x" || catAns === "exclude") {
            const reason = await promptLine("      Exclude reason (optional): ");
            editedSplits.push({
              description: it.description,
              amount: it.amount,
              categoryKey: null,
              excludedFromBudget: true,
              excludeReason: reason || it.description,
            });
          } else {
            const chosen = catAns || def;
            editedSplits.push({
              description: it.description,
              amount: it.amount,
              categoryKey: validCats.has(chosen) ? chosen : def,
              excludedFromBudget: false,
              excludeReason: null,
            });
          }
        }
        ctx.db.setTransactionSplits(tx.id, editedSplits);
        console.log(c.green(`  ✓ Saved ${editedSplits.length} customized splits!\n`));
      } else if (ans === "c") {
        const catKey = (
          await promptLine("  Category key for whole transaction: ")
        ).trim().toLowerCase();
        if (validCats.has(catKey)) {
          ctx.db.updateTransactionCategory(tx.id, catKey, "user");
          console.log(c.green(`  ✓ Categorized whole tx → ${catKey}\n`));
        } else {
          console.log(c.yellow(`  Unknown category "${catKey}", skipped.\n`));
        }
      } else if (ans === "m") {
        await cmdTxSplit(ctx, tx.id, []);
        console.log("");
      } else if (ans === "x") {
        const reason = await promptLine("  Exclude reason (e.g. Mudanza): ");
        ctx.db.setTransactionExcluded(tx.id, true, reason || match.subject);
        console.log(c.magenta("  ◇ Excluded whole tx from regular budgets.\n"));
      } else {
        console.log("");
      }
    }
  } finally {
    await finder.close();
  }

  if (ctx.json) {
    console.log(JSON.stringify({ scope: scopeLabel, results }, null, 2));
  } else {
    const matchedCount = results.filter((r) => r.matched).length;
    console.log(
      renderSection(
        `Receipt Scan Complete: ${matchedCount}/${targets.length} matched`,
      ),
    );
  }
}
