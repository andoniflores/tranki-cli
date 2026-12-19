# tranki-cli

Local-first personal & household finance CLI built on the domain model from **Tranki** — with zero Postgres, zero Docker, zero bank login passwords, and exact peso-level (`CLP` integer) accounting.

## Why `tranki-cli`?

- **Zero infrastructure**: Stores everything in a single local SQLite database (`~/.tranki/tranki.db`) via Node 22's built-in `node:sqlite`.
- **Bank statement PDF ingestion**: Banco Falabella Cuenta Corriente and Tarjeta CMR, Banco de Chile / Edwards Cuenta Corriente and national Visa in CLP, and Banco BICE Cuenta Corriente. Supports password-protected PDFs, installments and mandatory `opening + credits - debits === closing` reconciliation. Falabella CMR also supports cardholder legends and Ley 20.956 10-peso rounding. CSV and manual entry are available.
- **No double-counting**: Automatically detects and links `InternalTransfer` pairs (e.g., paying Tarjeta CMR from Cuenta Corriente) and excludes them from expenses.
- **Rule-first categorization**: User rules → built-in 100+ Chilean merchant catalog (`$0` token cost) → interactive triage (`tranki categorize`) → optional model-agnostic AI fallback (`--ai` with Gemini/OpenAI/Anthropic).
- **Curate monthly budgets**: Maintain a `default` monthly budget template + per-month overrides, or run `tranki budget curate` to review your 3-month average and curate next month's budget inline.
- **Find where to make cuts**: `tranki cuts` surfaces budget overruns, frequent discretionary leaks (annualized ×12), recurring subscriptions & bank fees, and month-over-month spikes.
- **Cuotas & Commitments forecast**: `tranki cuotas` and `tranki commitments` project your fixed monthly obligations over the next 6–12 months and highlight exactly when installment plans finish and free up cashflow.
- **What-If simulator**: `tranki whatif` deterministically simulates percentage or fixed CLP cuts and commitment cancellations, showing exact new completion dates for your `SavingsGoal`s.
- **Bilingual (`es` / `en`) & exportable**: Switch language anytime (`tranki config locale es|en`), use `--json` for scripting, or export a self-contained visual HTML report (`tranki export --format html`).

## Quick Start

```bash
pnpm install
pnpm build

# Option A: Try everything immediately with 3 months of realistic Chilean sample data
./bin/tranki.mjs demo --db /tmp/demo.db
./bin/tranki.mjs report --db /tmp/demo.db
./bin/tranki.mjs cuts --db /tmp/demo.db
./bin/tranki.mjs trends --months 3 --db /tmp/demo.db
./bin/tranki.mjs cuotas --db /tmp/demo.db
./bin/tranki.mjs commitments --db /tmp/demo.db
./bin/tranki.mjs whatif --cut delivery=60% --cut dining=40% --cancel "Smart Fit" --db /tmp/demo.db
./bin/tranki.mjs export --format html --out /tmp/tranki-nov.html --db /tmp/demo.db

# Option B: Link globally so you can just run `tranki` anywhere
npm link
tranki init
```

## Automatic Gmail Statement Sync (Zero Manual Downloads)

Pull historical and new supported PDF statements directly from Gmail (including archived emails in `[Gmail]/All Mail` / `[Gmail]/Todos`) using **read-only IMAP** and a Google App Password. The default query includes Falabella, Banco Edwards (`enviodigital@bancoedwards.cl`) and Banco BICE (`reply@bice.cl`) statement messages:

1. Enable 2-Step Verification on your Google Account and generate a 16-character App Password at https://myaccount.google.com/apppasswords (IMAP is enabled automatically on Gmail — no Gmail settings change needed).
2. Connect once (asks only for your Gmail address and App Password; pass `--advanced` for custom IMAP servers):
   ```bash
   tranki email setup
   ```
3. Preview everything found in your inbox (read-only, downloads nothing):
   ```bash
   tranki sync --dry-run
   ```
4. Download and import the PDFs in one command. Tranki reuses passwords entered during the same sync. Use `--password-file` with one password per line to provide several up front.
   ```bash
   tranki sync
   # Or with a PDF password file / date filter / custom Gmail search:
   tranki sync --password-file ~/.pdf-passwords
   tranki sync --since 2025-01-01
   tranki sync --query 'has:attachment filename:pdf from:bancofalabella'
   # If some PDFs failed earlier (e.g. wrong password), retry locally without re-downloading:
   tranki sync --retry --password <pdf-password>
   ```
5. Check status or remove saved email credentials anytime:
   ```bash
   tranki email status
   tranki email test
   tranki email clear
   ```

## Typical Monthly Workflow

Keep the original `PDF*.pdf` filename when importing Banco BICE locally. Tranki uses its date to resolve the year of the printed movements and checks the daily balances. The imported period runs from the opening balance date through the last posted movement. For Banco de Chile / Edwards Visa, Tranki imports the national CLP section.

1. **Import your statements** (single PDF, multiple PDFs, or a whole folder):
   ```bash
   tranki import ~/Downloads/ECBF_CC_202611.pdf ~/Downloads/"Estado de Cuenta CMR_112026.pdf"
   # Or pass a password file (one password per line, read in memory only):
   tranki import ~/Downloads/statements/ --password-file ~/.pdf-passwords
   ```
2. **Name your cardholders once** (for CMR primary `T` and additional `A1`):
   ```bash
   tranki accounts cardholders
   tranki accounts cardholders set T "Titular" --member Titular
   tranki accounts cardholders set A1 "Pareja" --member Pareja
   ```
3. **Classify unknown merchants, create custom categories, or exclude one-off events** (like a move, furnishing gift, or windfall that shouldn't skew monthly budgets):
   ```bash
   tranki categorize
   # Inside `tranki categorize`:
   #   [n] Create a new category on the spot
   #   [x] Exclude merchant as one-off / extraordinary (kept in ledger, excluded from budgets & cuts)
   #   [i] Inspect & handle individual transactions of a merchant one by one
   # Or manage directly from CLI:
   tranki categories add "Amoblado Casa"
   tranki tx exclude <txId1> <txId2> --reason "Mudanza / Regalo familiar"
   tranki tx --excluded
   tranki tx --income --month 2026-11
   # Re-target a late-landing salary to the month it belongs to (keeps bank date intact):
   tranki tx move <txId> 2026-10
   # Align credit card charges to their statement billing month (e.g. 30 Oct–29 Nov -> 2026-11):
   tranki config cc-month statement
   # Optional LLM batch classification for remaining unknowns (encrypted key + safe limits):
   tranki ai setup          # Saves provider/model/API key encrypted (AES-256-GCM, 0600) in ~/.tranki/ai-config.json
   tranki ai status         # Inspect configured provider, model, key source (never prints key)
   tranki ai review         # Review all AI-classified merchants (--month YYYY-MM, --category <key>)
   tranki ai clear          # Remove saved AI config
   tranki tx --source ai    # List individual transactions classified by AI (supports ai|user|rule|catalog)
   tranki categorize --ai --dry-run
   tranki categorize --ai --month 2026-11 --min-amount 10k --limit 60 --batch-size 50 --max-requests 1 --max-tokens 2048 --delay 1000 --timeout 30000
   # Or override provider/model/key via env or flags (default Google model: gemini-3.5-flash-lite):
   GEMINI_API_KEY=... tranki categorize --ai --provider google --model gemini-3.5-flash-lite
   ```
4. **Split broad merchants (Lider, Falabella, Uber Eats, Jumbo, Sodimac) using your Gmail boletas/receipts**:
   ```bash
   # Preview matching Gmail receipts & parsed line items for a month or specific merchant:
   tranki receipts 2026-11 --dry-run
   tranki receipts 2026-11 --merchant lider
   tranki receipts <txId>
   # Or split any transaction manually (supports `=rest` and `x=` to exclude a one-off item):
   tranki tx split <txId> groceries=80k pets=20k "x=45k:Tostadora mudanza"
   tranki tx show <txId>
   tranki tx unsplit <txId>
   ```
5. **Check where your money went & where to cut**:
   ```bash
   tranki report 2026-11
   tranki cuts 2026-11
   tranki trends --months 6
   ```
6. **Curate next month's budget**:
   ```bash
   tranki budget curate 2026-12
   # Or set individual categories:
   tranki budget set groceries 380k --month 2026-12
   tranki budget set delivery 50k --default
   ```
7. **Plan cuotas, savings goals & what-if cuts**:
   ```bash
   tranki cuotas
   tranki commitments
   tranki goals add "Fondo de Emergencia" 6m --current 2.1m
   tranki whatif --cut delivery=50% --cut dining=40k --save "Plan 2027"
   ```
8. **Export a standalone visual HTML report or CSV**:
   ```bash
   tranki export --month 2026-11 --format html --out report-2026-11.html
   tranki export --month 2026-11 --format csv --out tx-2026-11.csv
   ```

## Security & Privacy

- **100% local-first**: No cloud backend, no telemetry, and no bank credentials. Everything stays on your machine under `~/.tranki/` (`0700` directory, `0600` files).
- **Encrypted secrets & archives at rest (AES-256-GCM)**:
  - Saved Gmail App Passwords are never written in plaintext — they are encrypted with AES-256-GCM (authenticated encryption) using either a `0600` local master key (`~/.tranki/.master.key` via HKDF-SHA256) or an optional passphrase (`TRANKI_MASTER_PASSWORD` via `scrypt`). You can also pass `--no-save-pass` during `tranki email setup` to avoid storing the App Password on disk altogether.
  - Downloaded statement PDFs in `~/.tranki/statements/` are encrypted at rest (`.pdf.enc`, `0600`) and decrypted only in memory when needed.
  - Gmail receipt/boleta PDFs are parsed strictly in memory and never saved unencrypted to disk.
  - Bank PDF passwords are used in memory only and are never saved.
- **Safe optional AI categorization**:
  - Save your AI provider (`google` default `gemini-3.5-flash-lite`, `openai`, or `anthropic`) via `tranki ai setup` — the API key is encrypted at rest with AES-256-GCM (`~/.tranki/ai-config.json`, `0600`, never stored in plaintext) and can be overridden anytime via environment variables (`AI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`).
  - When you explicitly pass `--ai`, API keys are sent only via HTTP headers (e.g. `x-goog-api-key`, never in URLs) and only deduplicated merchant names (never balances, account numbers, or raw statements) are sent.
  - Built-in cost & rate-limit guardrails: preview with `--dry-run`, cap merchants (`--limit` / `--max-merchants`, default `60`), batch size (`--batch-size`, default `50`), requests (`--max-requests`, default `1`), output tokens (`--max-tokens`, default `2048`), request pacing (`--delay`, default `1000` ms), timeout (`--timeout`, default `30000` ms), and immediate stop on HTTP `429` with per-batch persistence (no retry loop).

## Development & Tests

```bash
pnpm typecheck
pnpm test
pnpm build
```
