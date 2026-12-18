import type { Category, Locale } from "./types.js";

/**
 * Default bilingual category catalog aligned with Tranki's GLOSSARY.md
 * plus granular categories for actionable budget curation & cut-finding.
 */
export const DEFAULT_CATEGORIES: readonly Category[] = [
  { key: "housing", labelEn: "Housing & Rent", labelEs: "Vivienda y Arriendo", kind: "expense", isEssential: true, sortOrder: 10 },
  { key: "utilities", labelEn: "Utilities & Telecom", labelEs: "Servicios Básicos y Telecom", kind: "expense", isEssential: true, sortOrder: 20 },
  { key: "groceries", labelEn: "Groceries", labelEs: "Supermercado", kind: "expense", isEssential: true, sortOrder: 30 },
  { key: "transport", labelEn: "Transport & Fuel", labelEs: "Transporte y Bencina", kind: "expense", isEssential: true, sortOrder: 40 },
  { key: "health", labelEn: "Health & Pharmacy", labelEs: "Salud y Farmacia", kind: "expense", isEssential: true, sortOrder: 50 },
  { key: "education", labelEn: "Education", labelEs: "Educación", kind: "expense", isEssential: true, sortOrder: 60 },
  { key: "delivery", labelEn: "Delivery & Apps", labelEs: "Delivery y Apps", kind: "expense", isEssential: false, sortOrder: 70 },
  { key: "dining", labelEn: "Dining & Coffee", labelEs: "Restaurantes y Café", kind: "expense", isEssential: false, sortOrder: 80 },
  { key: "subscriptions", labelEn: "Subscriptions", labelEs: "Suscripciones", kind: "expense", isEssential: false, sortOrder: 90 },
  { key: "shopping", labelEn: "Shopping & Retail", labelEs: "Compras y Retail", kind: "expense", isEssential: false, sortOrder: 100 },
  { key: "entertainment", labelEn: "Entertainment & Leisure", labelEs: "Entretención y Ocio", kind: "expense", isEssential: false, sortOrder: 110 },
  { key: "personal", labelEn: "Personal Care", labelEs: "Cuidado Personal", kind: "expense", isEssential: false, sortOrder: 120 },
  { key: "pets", labelEn: "Pets", labelEs: "Mascotas", kind: "expense", isEssential: true, sortOrder: 130 },
  { key: "travel", labelEn: "Travel", labelEs: "Viajes", kind: "expense", isEssential: false, sortOrder: 140 },
  { key: "gifts", labelEn: "Gifts & Social", labelEs: "Regalos y Social", kind: "expense", isEssential: false, sortOrder: 150 },
  { key: "fees", labelEn: "Bank Fees & Interest", labelEs: "Comisiones e Intereses", kind: "expense", isEssential: false, sortOrder: 160 },
  { key: "other", labelEn: "Other", labelEs: "Otros", kind: "expense", isEssential: false, sortOrder: 170 },
  { key: "income", labelEn: "Income", labelEs: "Ingresos", kind: "income", isEssential: true, sortOrder: 200 },
  { key: "internal_transfer", labelEn: "Internal Transfer", labelEs: "Transferencia Interna", kind: "transfer", isEssential: true, sortOrder: 300 },
];

export function slugifyCategoryKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
}

export function getCategoryLabel(
  category: Pick<Category, "key" | "labelEn" | "labelEs"> | undefined,
  fallbackKey: string | null,
  locale: Locale,
): string {
  if (category) {
    return locale === "es" ? category.labelEs : category.labelEn;
  }
  if (!fallbackKey) {
    return locale === "es" ? "Sin categoría" : "Uncategorized";
  }
  return fallbackKey;
}
