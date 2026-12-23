import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { verifyWebhookSignature } from "./lib/hmac";
import { isValidIsoDate } from "./lib/rbac";

const http = httpRouter();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

async function authenticateSignedRequest(
  request: Request
): Promise<{ ok: true; rawBody: string } | { ok: false; response: Response }> {
  const secret = process.env.N8N_WEBHOOK_SECRET ?? "";
  const rawBody = await request.text();
  const verification = await verifyWebhookSignature({
    rawBody,
    secret,
    timestampHeader: request.headers.get("X-LendLoop-Timestamp"),
    signatureHeader: request.headers.get("X-LendLoop-Signature"),
  });

  if (!verification.valid) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "UNAUTHORIZED", detail: verification.reason },
        401
      ),
    };
  }
  return { ok: true, rawBody };
}

/**
 * Signed endpoint called by n8n Workflow 02 (Daily Overdue Reminders)
 * to retrieve overdue loans that have not yet been reminded today.
 */
http.route({
  path: "/api/n8n/overdue-loans",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateSignedRequest(request);
    if (!auth.ok) return auth.response;

    let todayIso = new Date().toISOString().slice(0, 10);
    if (auth.rawBody.trim().length > 0) {
      try {
        const parsed = JSON.parse(auth.rawBody) as { asOfDate?: string };
        if (parsed.asOfDate && isValidIsoDate(parsed.asOfDate)) {
          todayIso = parsed.asOfDate;
        }
      } catch {
        return jsonResponse({ error: "BAD_REQUEST", detail: "Invalid JSON body" }, 400);
      }
    }

    const loans = await ctx.runQuery(internal.automation.listOverdueLoansForDate, {
      todayIso,
    });

    return jsonResponse({
      asOfDate: todayIso,
      count: loans.length,
      loans,
    });
  }),
});

/**
 * Signed idempotent write-back called by n8n Workflows 01, 02, and 03
 * to record notification receipts, reminder completions, or workflow errors.
 */
http.route({
  path: "/api/n8n/automation-events",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticateSignedRequest(request);
    if (!auth.ok) return auth.response;

    let body: {
      idempotencyKey?: string;
      loanId?: string;
      eventType?:
        | "request_created"
        | "request_approved"
        | "request_declined"
        | "loan_returned"
        | "overdue_reminder"
        | "workflow_error";
      status?: "dispatched" | "sent" | "failed";
      summary?: string;
      workflowName?: string;
      executionId?: string;
      errorDetail?: string;
      reminderDateIso?: string;
    };

    try {
      body = JSON.parse(auth.rawBody);
    } catch {
      return jsonResponse({ error: "BAD_REQUEST", detail: "Invalid JSON body" }, 400);
    }

    if (
      !body.idempotencyKey ||
      !body.eventType ||
      !body.status ||
      !body.summary ||
      !body.workflowName
    ) {
      return jsonResponse(
        {
          error: "BAD_REQUEST",
          detail:
            "Missing required fields: idempotencyKey, eventType, status, summary, workflowName",
        },
        400
      );
    }

    const result = await ctx.runMutation(internal.automation.recordAutomationEvent, {
      idempotencyKey: body.idempotencyKey,
      loanId: body.loanId ? (body.loanId as Id<"loans">) : undefined,
      eventType: body.eventType,
      status: body.status,
      summary: body.summary,
      workflowName: body.workflowName,
      executionId: body.executionId,
      errorDetail: body.errorDetail,
      reminderDateIso:
        body.reminderDateIso && isValidIsoDate(body.reminderDateIso)
          ? body.reminderDateIso
          : undefined,
    });

    return jsonResponse({ ok: true, ...result }, 200);
  }),
});

export default http;
