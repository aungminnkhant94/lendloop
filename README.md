# LendLoop

> **Borrow what you need. Lend what you don't.**

A neighborhood tool-lending board built with **Next.js (App Router)**, **TypeScript**, **Clerk**, **Convex**, and **n8n** — engineered with server-enforced RBAC, data-minimized public queries, bidirectional HMAC-SHA256 webhook verification, idempotent write-backs, and fail-visible automation error handling.

---

## Architecture Overview

```
Browser (Next.js App Router + Clerk)
  │
  ├── Unauthenticated (/)
  │     └── Convex Query `tools.listPublicAvailable`
  │           └── Returns ONLY { id, name, category } (zero owner PII)
  │
  └── Authenticated (Clerk JWT → Convex)
        ├── Convex Mutations (`tools.*`, `loans.*`, `users.*`)
        │     ├── Server-side RBAC (`convex/lib/auth.ts` + `convex/lib/rbac.ts`)
        │     └── Schedules `internal.automation.dispatchRequestNotification`
        │           └── HMAC-SHA256 signed POST (with retry + failure audit)
        │                 ▼
        │          n8n (Self-hosted Docker)
        │           ├── 01-request-notification.json  (verify HMAC → notify → signed idempotent receipt)
        │           ├── 02-overdue-reminders.json     (daily cron → signed query → notify → signed idempotent receipt)
        │           └── 03-error-handler.json         (Error Trigger → ops alert + signed failure audit in Convex)
        │                 │
        └── Convex HTTP Actions (`convex/http.ts`) ◄──┘
              ├── POST /api/n8n/overdue-loans         (HMAC-verified)
              └── POST /api/n8n/automation-events     (HMAC-verified + idempotencyKey deduplication)
```

---

## Features Implemented

- **Public page (`/`)**:
  - Displays LendLoop tagline and a read-only grid of currently available tools (**name and category only — zero owner IDs, names, emails, or notes leave Convex**).
  - Includes a **"Sign in to lend or borrow"** CTA wired to Clerk.
- **Authenticated member experience**:
  - **All tools** with live availability (`Available` / `On Loan`), `Trusted Lender` badges, and category filters (`Power Tools`, `Garden`, `Kitchen`, `Camping`, `DIY & Auto`, `Other`).
  - **My listings**: create, edit, and soft-delete your own tools (prevents deleting a tool with an active approved loan).
  - **My requests**: borrow date-range requests (overlap-checked server-side), loan status, mark returned, and recent automation activity badge.
  - **Incoming requests**: approve/decline requests on your tools, mark returned, and view automation activity.
  - **Admin panel** (`role === "admin"`): remove any listing, view all neighborhood loans across users, and grant/revoke **Trusted Lender** status.
- **Bonus — Automation activity per loan**:
  - Each loan displays its most recent n8n event (`request approved sent to ... · 2m ago`, `Overdue reminder sent (2d past due) · 1d ago`, or explicit failure alert) stored in `automationEvents`.

---

## Security & Data-Minimization Decisions

1. **RBAC enforced in Convex functions (never UI-only):**
   - Every private query and mutation resolves the verified Clerk JWT via `ctx.auth.getUserIdentity()` and maps it to a server-side `users` record (`convex/lib/auth.ts`).
   - User roles (`user` | `admin`) are resolved strictly from the Clerk JWT `role` claim or the server-side `ADMIN_EMAILS` environment variable — never from client arguments.
   - Pure authorization and state-machine rules (`convex/lib/rbac.ts`) enforce owner-only edits, owner-or-admin deletes, owner-only request approval/decline, self-borrow prevention, date overlap checks, and admin-only `Trusted Lender` / global-loans access.
2. **Strict data minimization:**
   - Unauthenticated `tools.listPublicAvailable` projects only `{ id, name, category }`.
   - Outbound n8n notification payloads (`convex/automation.ts`) send only the specific counterparty's name, email, tool name, and dates — never full user documents, role fields, or unrelated listings.
   - Member loan queries strip email addresses; only admin views or internal automation actions access contact emails.
3. **Bidirectional HMAC-SHA256 webhook authentication + replay protection:**
   - Both Convex → n8n and n8n → Convex HTTP calls sign `${unixTimestamp}.${rawBody}` using HMAC-SHA256 (`X-LendLoop-Timestamp`, `X-LendLoop-Signature: sha256=<hex>`).
   - Receivers enforce a **±5 minute clock-skew window** and **constant-time signature comparison** (`convex/lib/hmac.ts` and `crypto.timingSafeEqual` inside n8n).
4. **Zero secrets in code or exported n8n workflows:**
   - All URLs and shared HMAC secrets are injected via environment variables (`process.env.*` in Convex, `$env.*` in n8n via Docker Compose). Automated tests scan `n8n/workflows/*.json` to ensure no credentials leak.
5. **Idempotent write-backs & fail-visible error handling:**
   - Every automation receipt carries a deterministic `idempotencyKey` (e.g., `overdue:${loanId}:${YYYY-MM-DD}` or `${deliveryId}:sent`) indexed in `automationEvents.by_idempotencyKey`. Retries acknowledge cleanly (`{ duplicate: true }`) without creating duplicate audit entries or double-counting reminders.
   - Convex retries outbound webhook dispatches with exponential backoff and logs a `failed` event if all attempts fail. All n8n HTTP nodes enable `retryOnFail` (`3` tries) and wire `settings.errorWorkflow` to **`03-error-handler.json`**, which notifies ops and writes a signed `workflow_error` audit record back to Convex so failures are never silent.

---

## Local Setup

### Prerequisites
- Node.js 20+ and npm
- Docker & Docker Compose (for self-hosted n8n)
- Free [Clerk](https://clerk.com) application (with a `convex` JWT template) and [Convex](https://convex.dev) project

### 1. Install dependencies & configure environment
```bash
npm install
cp .env.example .env.local
cp .env.example .env
```
Fill in your Clerk keys, Convex URLs, and a 32-byte random hex secret for `N8N_WEBHOOK_SECRET` and `N8N_ENCRYPTION_KEY`:
```bash
openssl rand -hex 32
```

### 2. Configure Clerk ↔ Convex auth & Convex server env vars
In Clerk Dashboard → **JWT Templates**, create a **Convex** template (optionally include `"role": "{{user.public_metadata.role}}"` so Clerk metadata can grant admin access alongside `ADMIN_EMAILS`).

Then start Convex and push server secrets:
```bash
npx convex dev
npx convex env set CLERK_JWT_ISSUER_DOMAIN "https://your-clerk-instance.clerk.accounts.dev"
npx convex env set ADMIN_EMAILS "admin@example.com"
npx convex env set N8N_WEBHOOK_URL "http://localhost:5678/webhook/lendloop-request-event"
npx convex env set N8N_WEBHOOK_SECRET "<same-64-char-hex-secret>"
```

### 3. Start self-hosted n8n & import workflows
```bash
docker compose up -d
```
Open `http://localhost:5678`, import the three workflow JSONs from `n8n/workflows/`:
1. `03-error-handler.json` (activate first, then select it as the Error Workflow in workflows 01 and 02)
2. `01-request-notification.json`
3. `02-overdue-reminders.json`

*(Note: When running Convex Cloud against local Docker n8n, expose port `5678` through a tunnel such as Cloudflare Tunnel or ngrok and set `N8N_WEBHOOK_URL` to the HTTPS tunnel URL.)*

### 4. Run Next.js & verification suite
```bash
npm test         # Unit tests: HMAC signing/replay, RBAC, loan state machine, n8n secret audit
npm run typecheck
npm run build
npm run dev      # http://localhost:3000
```

---

## What I Would Change for Production

1. **Secrets & Key Rotation:** Store webhook secrets in AWS Secrets Manager / KMS and support dual-key HMAC verification (`N8N_WEBHOOK_SECRET` + `N8N_WEBHOOK_SECRET_PREVIOUS`) for zero-downtime key rotation.
2. **Audit Trail & Compliance (especially for healthcare/regulated domains):**
   - Separate PHI/PII from operational event logs (reference opaque internal IDs in webhooks and n8n execution histories rather than sending sensitive fields through third-party workflow runners, and enable n8n execution-data pruning + encryption at rest).
   - Add an immutable append-only audit log recording `actorId`, `role`, `action`, `resourceId`, and `timestamp` for every admin action and data access event, streamed to centralized observability (e.g., Datadog/CloudTrail).
3. **Clerk Webhook Sync & Rate Limiting:** Sync user role/revocation updates immediately via Clerk webhooks (Svix-verified) so revoked admins lose access immediately without waiting for JWT expiry, and enforce per-user mutation rate limits in Convex and WAF rules in front of HTTP endpoints.
4. **Notification Delivery & Dead-Letter Queue:** Replace the mock/webhook sink with transactional email (Resend/SES) using verified SPF/DKIM/DMARC domains, plus a dead-letter queue and scheduled reconciliation job for failed webhook deliveries.
5. **E2E & Staging CI:** Run Playwright end-to-end tests covering public PII minimization, cross-user RBAC denial, and live n8n webhook round-trips in GitHub Actions against an isolated staging deployment before every release.
