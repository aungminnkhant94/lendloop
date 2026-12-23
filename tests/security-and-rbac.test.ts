import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  constantTimeEqual,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../convex/lib/hmac";
import {
  assertCanDecideLoan,
  assertCanMarkReturned,
  assertCanRequestLoan,
  buildReminderIdempotencyKey,
  canDeleteTool,
  canEditTool,
  canManageTrustedLender,
  canViewAllLoans,
  computeDaysOverdue,
  resolveServerRole,
  toPublicToolProjection,
  type LoanRecord,
  type ToolRecord,
} from "../convex/lib/rbac";

const SECRET = "test-secret-key-32-chars-minimum-0123456789";

test("HMAC-SHA256 signing & verification accepts valid fresh payload", async () => {
  const body = JSON.stringify({ loanId: "loan_1", status: "approved" });
  const now = 1_760_000_000;
  const { timestamp, signature } = await signWebhookPayload(body, SECRET, now);

  const res = await verifyWebhookSignature({
    rawBody: body,
    secret: SECRET,
    timestampHeader: timestamp,
    signatureHeader: signature,
    nowSeconds: now + 30,
  });
  assert.equal(res.valid, true);
});

test("HMAC verification rejects tampered body, wrong secret, and expired replay timestamp", async () => {
  const body = JSON.stringify({ loanId: "loan_1", status: "approved" });
  const now = 1_760_000_000;
  const { timestamp, signature } = await signWebhookPayload(body, SECRET, now);

  // Tampered payload
  const tampered = await verifyWebhookSignature({
    rawBody: JSON.stringify({ loanId: "loan_1", status: "returned" }),
    secret: SECRET,
    timestampHeader: timestamp,
    signatureHeader: signature,
    nowSeconds: now + 5,
  });
  assert.equal(tampered.valid, false);
  assert.match(tampered.reason ?? "", /mismatch/i);

  // Wrong secret
  const wrongSecret = await verifyWebhookSignature({
    rawBody: body,
    secret: "another-secret-key-32-chars-minimum-999999",
    timestampHeader: timestamp,
    signatureHeader: signature,
    nowSeconds: now + 5,
  });
  assert.equal(wrongSecret.valid, false);

  // Replay outside ±5 min window
  const replayed = await verifyWebhookSignature({
    rawBody: body,
    secret: SECRET,
    timestampHeader: timestamp,
    signatureHeader: signature,
    nowSeconds: now + 301,
  });
  assert.equal(replayed.valid, false);
  assert.match(replayed.reason ?? "", /replay/i);

  assert.equal(constantTimeEqual("sha256=abc", "sha256=abc"), true);
  assert.equal(constantTimeEqual("sha256=abc", "sha256=abd"), false);
});

test("Public tool projection strips owner details and internal fields (data minimization)", () => {
  const tool: ToolRecord = {
    _id: "tool_42",
    name: "Cordless Drill",
    category: "power-tools",
    condition: "good",
    description: "Private pickup note: behind blue shed",
    ownerId: "user_secret_owner",
    isActive: true,
  };
  const pub = toPublicToolProjection(tool);
  assert.deepEqual(pub, {
    id: "tool_42",
    name: "Cordless Drill",
    category: "power-tools",
  });
  assert.equal("ownerId" in pub, false);
  assert.equal("description" in pub, false);
});

test("RBAC enforces user vs admin permissions strictly server-side", () => {
  const alice = { id: "user_alice", role: "user" as const };
  const bob = { id: "user_bob", role: "user" as const };
  const admin = { id: "user_admin", role: "admin" as const };

  // Role resolution never trusts client-provided flags; derives from JWT claim or server allowlist
  assert.equal(
    resolveServerRole({ email: "alice@example.com", adminEmailsEnv: "admin@example.com" }),
    "user"
  );
  assert.equal(
    resolveServerRole({ email: "ADMIN@example.com", adminEmailsEnv: "admin@example.com" }),
    "admin"
  );
  assert.equal(resolveServerRole({ jwtRole: "admin", email: "any@example.com" }), "admin");

  // Edit: only owner
  assert.equal(canEditTool(alice, "user_alice"), true);
  assert.equal(canEditTool(bob, "user_alice"), false);

  // Delete: owner OR admin, never another user
  assert.equal(canDeleteTool(alice, "user_alice"), true);
  assert.equal(canDeleteTool(admin, "user_alice"), true);
  assert.equal(canDeleteTool(bob, "user_alice"), false);

  // Admin-only actions
  assert.equal(canManageTrustedLender(admin), true);
  assert.equal(canManageTrustedLender(alice), false);
  assert.equal(canViewAllLoans(admin), true);
  assert.equal(canViewAllLoans(alice), false);
});

test("Loan state transitions prevent self-borrowing, overlapping dates, and unauthorized actions", () => {
  const alice = { id: "user_alice", role: "user" as const };
  const bob = { id: "user_bob", role: "user" as const };
  const charlie = { id: "user_charlie", role: "user" as const };

  const tool: ToolRecord = {
    _id: "tool_1",
    name: "Pressure Washer",
    category: "garden",
    condition: "like-new",
    description: "2000 PSI electric washer",
    ownerId: "user_alice",
    isActive: true,
  };

  const approvedLoan: LoanRecord = {
    _id: "loan_1",
    toolId: "tool_1",
    ownerId: "user_alice",
    borrowerId: "user_bob",
    startDate: "2026-12-24",
    endDate: "2026-12-26",
    status: "approved",
  };

  // Owner cannot borrow own tool
  assert.throws(
    () =>
      assertCanRequestLoan({
        actor: alice,
        tool,
        startDate: "2026-12-27",
        endDate: "2026-12-28",
        existingLoans: [],
      }),
    /own tool/i
  );

  // Overlapping dates blocked
  assert.throws(
    () =>
      assertCanRequestLoan({
        actor: charlie,
        tool,
        startDate: "2026-12-25",
        endDate: "2026-12-27",
        existingLoans: [approvedLoan],
      }),
    /already booked/i
  );

  // Non-overlapping dates allowed
  assert.doesNotThrow(() =>
    assertCanRequestLoan({
      actor: charlie,
      tool,
      startDate: "2026-12-27",
      endDate: "2026-12-28",
      existingLoans: [approvedLoan],
    })
  );

  // Only owner can approve/decline pending request
  const pendingLoan: LoanRecord = {
    _id: "loan_2",
    toolId: "tool_1",
    ownerId: "user_alice",
    borrowerId: "user_charlie",
    startDate: "2026-12-27",
    endDate: "2026-12-28",
    status: "pending",
  };
  assert.throws(
    () =>
      assertCanDecideLoan({
        actor: charlie,
        loan: pendingLoan,
        decision: "approved",
        existingLoans: [approvedLoan, pendingLoan],
      }),
    /FORBIDDEN/i
  );
  assert.doesNotThrow(() =>
    assertCanDecideLoan({
      actor: alice,
      loan: pendingLoan,
      decision: "approved",
      existingLoans: [approvedLoan, pendingLoan],
    })
  );

  // Unrelated third party cannot mark loan returned
  assert.throws(() => assertCanMarkReturned(charlie, approvedLoan), /FORBIDDEN/i);
  assert.doesNotThrow(() => assertCanMarkReturned(alice, approvedLoan));
  assert.doesNotThrow(() => assertCanMarkReturned(bob, approvedLoan));
});

test("Overdue calculation & idempotency key generation are deterministic", () => {
  assert.equal(computeDaysOverdue("2026-12-20", "2026-12-23"), 3);
  assert.equal(computeDaysOverdue("2026-12-23", "2026-12-23"), 0);
  assert.equal(computeDaysOverdue("2026-12-25", "2026-12-23"), 0);
  assert.equal(
    buildReminderIdempotencyKey("loan_99", "2026-12-23"),
    "overdue:loan_99:2026-12-23"
  );
});

test("Exported n8n workflow JSONs are valid, wire error handling, and contain zero hardcoded secrets", () => {
  const dir = path.resolve(process.cwd(), "n8n", "workflows");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  assert.deepEqual(files, [
    "01-request-notification.json",
    "02-overdue-reminders.json",
    "03-error-handler.json",
  ]);

  const forbiddenSecretPatterns = [
    /sk_live_|sk_test_|pk_live_|pk_test_/i,
    /hooks\.slack\.com\/services\/[A-Z0-9]+/i,
    /discord\.com\/api\/webhooks\/\d+/i,
    /Bearer\s+[A-Za-z0-9._-]{20,}/,
  ];

  for (const file of files) {
    const raw = fs.readFileSync(path.join(dir, file), "utf8");
    const parsed = JSON.parse(raw) as {
      name: string;
      nodes: { name: string; type: string; retryOnFail?: boolean }[];
      settings?: { errorWorkflow?: string };
    };
    assert.ok(parsed.name && parsed.nodes.length >= 4, `${file} should define workflow nodes`);

    for (const pat of forbiddenSecretPatterns) {
      assert.equal(pat.test(raw), false, `${file} must not contain hardcoded secrets`);
    }

    if (file !== "03-error-handler.json") {
      assert.equal(
        parsed.settings?.errorWorkflow,
        "LendLoop 03 — Error Handler & Alerting",
        `${file} must attach the centralized error workflow`
      );
      const httpNodes = parsed.nodes.filter((n) => n.type === "n8n-nodes-base.httpRequest");
      assert.ok(httpNodes.length >= 1);
      for (const n of httpNodes) {
        assert.equal(n.retryOnFail, true, `${file} HTTP node "${n.name}" must enable retryOnFail`);
      }
    }
  }
});
