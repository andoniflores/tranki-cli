import type {
  AccountCardholder,
  CardholderRole,
  ParsedCardholder,
  ParsedTransaction,
} from "./types.js";

export interface CardholderDraft {
  code: string;
  role: CardholderRole;
  suggestedLabel: string;
  maskedCardNumber: string | null;
}

export interface ResolvedCardholderAttribution {
  code: string;
  role: CardholderRole;
  label: string;
  memberId: string | null;
}

export function formatCardholderLabel(rawName: string): string {
  const cleaned = rawName.trim().replace(/\s+/g, " ");
  if (cleaned.length === 0) return "";
  return cleaned
    .toLowerCase()
    .split(" ")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function findUnconfiguredCardholders(
  existing: readonly Pick<AccountCardholder, "code">[],
  discovered: readonly ParsedCardholder[],
): CardholderDraft[] {
  const configuredCodes = new Set(
    existing.map((item) => item.code.trim().toUpperCase()),
  );
  const drafts: CardholderDraft[] = [];

  for (const cardholder of discovered) {
    const code = cardholder.code.trim().toUpperCase();
    if (!code || configuredCodes.has(code)) continue;
    configuredCodes.add(code);

    const suggestedLabel = cardholder.statementName
      ? formatCardholderLabel(cardholder.statementName)
      : cardholder.role === "primary"
        ? `Titular (${code})`
        : `Adicional (${code})`;

    drafts.push({
      code,
      role: cardholder.role,
      suggestedLabel,
      maskedCardNumber: cardholder.maskedCardNumber ?? null,
    });
  }

  return drafts;
}

export function resolveTransactionCardholder(
  transaction: Pick<ParsedTransaction, "cardholderCode">,
  accountCardholders: readonly Pick<
    AccountCardholder,
    "code" | "role" | "label" | "memberId"
  >[],
): ResolvedCardholderAttribution | undefined {
  if (!transaction.cardholderCode) return undefined;
  const targetCode = transaction.cardholderCode.trim().toUpperCase();
  const match = accountCardholders.find(
    (cardholder) => cardholder.code.trim().toUpperCase() === targetCode,
  );
  if (!match) return undefined;

  return {
    code: match.code.trim().toUpperCase(),
    role: match.role,
    label: match.label,
    memberId: match.memberId,
  };
}
