export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

/**
 * Zero-dependency CLI argument parser supporting:
 * --flag value, --flag=value, --bool-flag, repeated flags (--cut a=1 --cut b=2), and short aliases.
 */
export function parseArgv(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};

  const SHORT_MAP: Record<string, string> = {
    h: "help",
    m: "month",
    c: "category",
    a: "account",
    d: "date",
    p: "password",
    o: "out",
    f: "format",
    l: "limit",
    n: "months",
    j: "json",
  };

  const BOOLEAN_FLAGS = new Set([
    "help",
    "json",
    "es",
    "en",
    "default",
    "auto",
    "ai",
    "all",
    "dry-run",
    "income",
    "credits",
    "uncategorized",
    "transfers",
    "essential",
    "regex",
    "yes",
    "list",
    "no-transfers",
    "reset",
    "download-only",
    "retry",
    "rescan",
    "no-save-pass",
    "advanced",
    "all-pdfs",
    "excluded",
    "include-excluded",
  ]);

  const setFlag = (key: string, val: string | boolean) => {
    const existing = flags[key];
    if (existing === undefined) {
      flags[key] = val;
    } else if (Array.isArray(existing)) {
      if (typeof val === "string") existing.push(val);
    } else if (typeof existing === "string" && typeof val === "string") {
      flags[key] = [existing, val];
    } else {
      flags[key] = val;
    }
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eqIdx = body.indexOf("=");
      if (eqIdx >= 0) {
        const key = body.slice(0, eqIdx);
        const val = body.slice(eqIdx + 1);
        setFlag(key, val);
      } else if (BOOLEAN_FLAGS.has(body)) {
        setFlag(body, true);
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          setFlag(body, next);
          i++;
        } else {
          setFlag(body, true);
        }
      }
      continue;
    }

    if (arg.startsWith("-") && arg.length === 2) {
      const shortKey = arg[1]!;
      const mapped = SHORT_MAP[shortKey] ?? shortKey;
      if (BOOLEAN_FLAGS.has(mapped)) {
        setFlag(mapped, true);
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          setFlag(mapped, next);
          i++;
        } else {
          setFlag(mapped, true);
        }
      }
      continue;
    }

    positionals.push(arg);
  }

  return { positionals, flags };
}

export function getStringFlag(
  flags: ParsedArgs["flags"],
  key: string,
): string | undefined {
  const val = flags[key];
  if (typeof val === "string") return val;
  if (Array.isArray(val)) return val[val.length - 1];
  return undefined;
}

export function getMultiStringFlag(
  flags: ParsedArgs["flags"],
  key: string,
): string[] {
  const val = flags[key];
  if (typeof val === "string") return [val];
  if (Array.isArray(val)) return val;
  return [];
}

export function getBoolFlag(
  flags: ParsedArgs["flags"],
  key: string,
): boolean {
  return flags[key] === true;
}

export function getIntFlag(
  flags: ParsedArgs["flags"],
  key: string,
): number | undefined {
  const raw = getStringFlag(flags, key);
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || String(parsed) !== trimmed) {
    throw new Error(`Invalid integer value for --${key}: "${raw}"`);
  }
  return parsed;
}
