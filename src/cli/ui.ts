import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

const COLOR_ENABLED =
  !process.env.NO_COLOR &&
  process.env.TERM !== "dumb" &&
  (stdout.isTTY ?? false);

function wrap(code: string, text: string): string {
  if (!COLOR_ENABLED) return text;
  return `\x1b[${code}m${text}\x1b[0m`;
}

export const c = {
  bold: (s: string) => wrap("1", s),
  dim: (s: string) => wrap("2", s),
  red: (s: string) => wrap("31", s),
  green: (s: string) => wrap("32", s),
  yellow: (s: string) => wrap("33", s),
  blue: (s: string) => wrap("34", s),
  magenta: (s: string) => wrap("35", s),
  cyan: (s: string) => wrap("36", s),
  white: (s: string) => wrap("37", s),
  boldGreen: (s: string) => wrap("1;32", s),
  boldRed: (s: string) => wrap("1;31", s),
  boldYellow: (s: string) => wrap("1;33", s),
  boldCyan: (s: string) => wrap("1;36", s),
};

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*m/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, "");
}

export function visibleLength(s: string): number {
  return stripAnsi(s).length;
}

export function padEndVisible(s: string, width: number): string {
  const len = visibleLength(s);
  if (len >= width) return s;
  return s + " ".repeat(width - len);
}

export function padStartVisible(s: string, width: number): string {
  const len = visibleLength(s);
  if (len >= width) return s;
  return " ".repeat(width - len) + s;
}

export function truncateVisible(s: string, maxWidth: number): string {
  const plain = stripAnsi(s);
  if (plain.length <= maxWidth) return s;
  if (maxWidth <= 1) return plain.slice(0, maxWidth);
  return `${plain.slice(0, maxWidth - 1)}…`;
}

export interface TableColumn {
  header: string;
  align?: "left" | "right";
  maxWidth?: number;
}

export function renderTable(
  columns: readonly TableColumn[],
  rows: ReadonlyArray<readonly string[]>,
): string {
  const widths = columns.map((col, idx) => {
    let w = visibleLength(col.header);
    for (const row of rows) {
      const cell = row[idx] ?? "";
      const cellLen = visibleLength(cell);
      if (cellLen > w) w = cellLen;
    }
    if (col.maxWidth && w > col.maxWidth) {
      w = col.maxWidth;
    }
    return w;
  });

  const formatRow = (cells: readonly string[], isHeader = false): string =>
    cells
      .map((raw, idx) => {
        const col = columns[idx]!;
        const w = widths[idx]!;
        const val = col.maxWidth ? truncateVisible(raw, col.maxWidth) : raw;
        const padded =
          col.align === "right" ? padStartVisible(val, w) : padEndVisible(val, w);
        return isHeader ? c.bold(padded) : padded;
      })
      .join("  ");

  const headerLine = formatRow(
    columns.map((col) => col.header),
    true,
  );
  const sepLine = c.dim(widths.map((w) => "─".repeat(w)).join("  "));
  const bodyLines = rows.map((r) => formatRow(r));
  return [headerLine, sepLine, ...bodyLines].join("\n");
}

export function renderBar(
  ratio: number,
  width = 18,
  colorFn: (s: string) => string = c.cyan,
): string {
  const clamped = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(clamped * width);
  const empty = Math.max(0, width - filled);
  return `${colorFn("█".repeat(filled))}${c.dim("░".repeat(empty))}`;
}

export function renderBudgetBar(
  actual: number,
  budget: number,
  width = 16,
): string {
  if (budget <= 0) return c.dim("─".repeat(width));
  const ratio = actual / budget;
  const color =
    ratio > 1 ? c.red : ratio >= 0.8 ? c.yellow : c.green;
  return renderBar(Math.min(1, ratio), width, color);
}

export function renderSection(title: string): string {
  return `\n${c.boldCyan(title)}\n${c.dim("═".repeat(Math.max(40, visibleLength(title) + 4)))}`;
}

export function renderBanner(title: string, subtitle?: string): string {
  const line = c.dim("━".repeat(62));
  const sub = subtitle ? `\n${c.dim(subtitle)}` : "";
  return `${line}\n${c.boldCyan(title)}${sub}\n${line}`;
}

export async function promptLine(question: string): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(question);
    return answer.trim();
  } finally {
    rl.close();
  }
}

export async function promptHidden(question: string): Promise<string> {
  if (!stdin.isTTY) {
    return promptLine(question);
  }
  return new Promise((resolve) => {
    stdout.write(question);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    let value = "";

    const onData = (buf: Buffer) => {
      const ch = buf.toString("utf8");
      if (ch === "\r" || ch === "\n") {
        stdin.removeListener("data", onData);
        stdin.setRawMode(Boolean(wasRaw));
        stdin.pause();
        stdout.write("\n");
        resolve(value);
      } else if (ch === "\u0003") {
        stdin.removeListener("data", onData);
        stdin.setRawMode(Boolean(wasRaw));
        stdin.pause();
        stdout.write("\n");
        process.exit(130);
      } else if (ch === "\u007f" || ch === "\b") {
        if (value.length > 0) {
          value = value.slice(0, -1);
          stdout.write("\b \b");
        }
      } else {
        value += ch;
        stdout.write("*");
      }
    };

    stdin.on("data", onData);
  });
}
