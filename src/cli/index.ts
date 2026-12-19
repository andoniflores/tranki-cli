import { pathToFileURL } from "node:url";
import { resolveDefaultDbPath, TrankiDatabase } from "../db/database.js";
import { getBoolFlag, getStringFlag, parseArgv } from "./args.js";
import {
  cmdAccounts,
  cmdAdd,
  cmdAi,
  cmdBudget,
  cmdCategories,
  cmdCategorize,
  cmdCommitments,
  cmdConfig,
  cmdCuotas,
  cmdCuts,
  cmdDemo,
  cmdExport,
  cmdGoals,
  cmdImport,
  cmdInit,
  cmdReport,
  cmdRules,
  cmdTransfers,
  cmdTrends,
  cmdTx,
  cmdWhatIf,
  printHelp,
  type CliContext,
} from "./commands.js";
import {
  cmdEmail,
  cmdEmailSync,
} from "./email-commands.js";
import { cmdReceipts } from "./receipt-commands.js";
import { c } from "./ui.js";

export async function runCli(argv: readonly string[]): Promise<number> {
  const args = parseArgv(argv);
  const command = (args.positionals[0] ?? "status").toLowerCase();

  if (
    getBoolFlag(args.flags, "help") ||
    command === "help" ||
    command === "-h" ||
    command === "--help"
  ) {
    const locale = getBoolFlag(args.flags, "en") ? "en" : "es";
    printHelp(locale);
    return 0;
  }

  const dbPath = getStringFlag(args.flags, "db") ?? resolveDefaultDbPath();
  const db = new TrankiDatabase(dbPath);

  try {
    const settings = db.getSettings();
    const locale = getBoolFlag(args.flags, "en")
      ? "en"
      : getBoolFlag(args.flags, "es")
        ? "es"
        : settings.locale;
    const json = getBoolFlag(args.flags, "json");

    const ctx: CliContext = { db, locale, json };

    switch (command) {
      case "status":
      case "dashboard":
        cmdReport(ctx, args, true);
        break;
      case "init":
        await cmdInit(ctx);
        break;
      case "config":
        cmdConfig(ctx, args);
        break;
      case "import":
        await cmdImport(ctx, args);
        break;
      case "email":
        await cmdEmail(ctx, args);
        break;
      case "sync":
      case "sync-email":
        await cmdEmailSync(ctx, args);
        break;
      case "add":
        await cmdAdd(ctx, args);
        break;
      case "tx":
      case "transactions":
      case "ls":
        await cmdTx(ctx, args);
        break;
      case "receipts":
      case "invoices":
      case "boletas":
        await cmdReceipts(ctx, args);
        break;
      case "categorize":
      case "cat":
        await cmdCategorize(ctx, args);
        break;
      case "ai":
        await cmdAi(ctx, args);
        break;
      case "categories":
      case "cats":
        cmdCategories(ctx, args);
        break;
      case "rules":
        cmdRules(ctx, args);
        break;
      case "transfers":
        cmdTransfers(ctx, args);
        break;
      case "accounts":
        cmdAccounts(ctx, args);
        break;
      case "budget":
      case "budgets":
        await cmdBudget(ctx, args);
        break;
      case "report":
      case "summary":
        cmdReport(ctx, args, false);
        break;
      case "trends":
        cmdTrends(ctx, args);
        break;
      case "cuts":
      case "leaks":
        cmdCuts(ctx, args);
        break;
      case "cuotas":
      case "installments":
        cmdCuotas(ctx, args);
        break;
      case "commitments":
      case "forecast":
        cmdCommitments(ctx, args);
        break;
      case "goals":
        cmdGoals(ctx, args);
        break;
      case "whatif":
      case "scenario":
      case "simulate":
        await cmdWhatIf(ctx, args);
        break;
      case "export":
        cmdExport(ctx, args);
        break;
      case "demo":
        cmdDemo(ctx);
        break;
      default:
        console.error(c.red(`Unknown command "${command}".`));
        printHelp(locale);
        return 1;
    }

    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (getBoolFlag(args.flags, "json")) {
      console.error(JSON.stringify({ error: message }));
    } else {
      console.error(c.red(`Error: ${message}`));
    }
    return 1;
  } finally {
    db.close();
  }
}

// Run directly ONLY when src/cli/index.{ts,js} itself is the main entrypoint
const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
