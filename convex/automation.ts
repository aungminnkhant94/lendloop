import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { signWebhookPayload } from "./lib/hmac";
import { buildReminderIdempotencyKey, computeDaysOverdue } from "./lib/rbac";
import {
  automationEventTypeValidator,
  automationStatusValidator,
} from "./schema";

/**
 * Fetches minimal notification payload for a loan event.
 * Data minimization: sends only the fields required to notify the relevant neighbor,
 * never full user tables, role metadata, or unrelated listings.
 */
export const getMinimalNotificationContext = internalQuery({
  args: {
    loanId: v.id("loans"),
    eventType: v.union(
      v.literal("request_created"),
      v.literal("request_approved"),
      v.literal("request_declined"),
      v.literal("loan_returned")
    ),
  },
  handler: async (ctx, args) => {
    const loan = await ctx.db.get(args.loanId);
    if (!loan) return null;
    const [tool, owner, borrower] = await Promise.all([
      ctx.db.get(loan.toolId),
      ctx.db.get(loan.ownerId),
      ctx.db.get(loan.borrowerId),
    ]);
    if (!tool || !owner || !borrower) return null;

    // Route strictly to the relevant counterparty
    const notifyOwner =
      args.eventType === "request_created" || args.eventType === "loan_returned";
    const recipient = notifyOwner ? owner : borrower;
    const actor = notifyOwner ? borrower : owner;

    return {
      loanId: loan._id,
      eventType: args.eventType,
      toolName: tool.name,
      status: loan.status,
      startDate: loan.startDate,
      endDate: loan.endDate,
      recipientName: recipient.displayName,
      recipientEmail: recipient.email,
      actorName: actor.displayName,
    };
  },
});

/**
 * Queries overdue approved loans that have not yet been reminded on `todayIso`.
 */
export const listOverdueLoansForDate = internalQuery({
  args: {
    todayIso: v.string(),
  },
  handler: async (ctx, args) => {
    const approved = await ctx.db
      .query("loans")
      .withIndex("by_status", (q) => q.eq("status", "approved"))
      .collect();

    const overdue = approved.filter(
      (loan) =>
        loan.endDate < args.todayIso && loan.lastReminderDate !== args.todayIso
    );

    const items = await Promise.all(
      overdue.map(async (loan) => {
        const [tool, borrower] = await Promise.all([
          ctx.db.get(loan.toolId),
          ctx.db.get(loan.borrowerId),
        ]);
        return {
          loanId: loan._id,
          idempotencyKey: buildReminderIdempotencyKey(loan._id, args.todayIso),
          toolName: tool?.name ?? "Borrowed tool",
          dueDate: loan.endDate,
          daysOverdue: computeDaysOverdue(loan.endDate, args.todayIso),
          borrowerName: borrower?.displayName ?? "Neighbor",
          borrowerEmail: borrower?.email ?? "",
        };
      })
    );

    return items.filter((item) => item.borrowerEmail.length > 0);
  },
});

/**
 * Idempotent writer for automation events (and overdue reminder receipts).
 * Repeated retries with the same `idempotencyKey` are acknowledged cleanly
 * without inserting duplicate rows or double-incrementing reminder counters.
 */
export const recordAutomationEvent = internalMutation({
  args: {
    idempotencyKey: v.string(),
    loanId: v.optional(v.id("loans")),
    eventType: automationEventTypeValidator,
    status: automationStatusValidator,
    summary: v.string(),
    workflowName: v.string(),
    executionId: v.optional(v.string()),
    errorDetail: v.optional(v.string()),
    reminderDateIso: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_idempotencyKey", (q) =>
        q.eq("idempotencyKey", args.idempotencyKey)
      )
      .unique();

    if (existing) {
      return { duplicate: true, eventId: existing._id };
    }

    const eventId = await ctx.db.insert("automationEvents", {
      idempotencyKey: args.idempotencyKey,
      loanId: args.loanId,
      eventType: args.eventType,
      status: args.status,
      summary: args.summary.slice(0, 240),
      workflowName: args.workflowName.slice(0, 100),
      executionId: args.executionId?.slice(0, 100),
      errorDetail: args.errorDetail?.slice(0, 500),
      createdAt: Date.now(),
    });

    if (
      args.loanId &&
      args.eventType === "overdue_reminder" &&
      args.status === "sent"
    ) {
      const loan = await ctx.db.get(args.loanId);
      if (loan) {
        await ctx.db.patch(args.loanId, {
          lastReminderDate:
            args.reminderDateIso ?? new Date().toISOString().slice(0, 10),
          reminderCount: loan.reminderCount + 1,
          updatedAt: Date.now(),
        });
      }
    }

    return { duplicate: false, eventId };
  },
});

/**
 * Sends a signed HMAC-SHA256 webhook to n8n when a loan is created or transitions state.
 * Retries transient network/5xx errors with exponential backoff and logs explicit
 * failure records if delivery still fails so nothing fails silently.
 */
export const dispatchRequestNotification = internalAction({
  args: {
    deliveryId: v.string(),
    loanId: v.id("loans"),
    eventType: v.union(
      v.literal("request_created"),
      v.literal("request_approved"),
      v.literal("request_declined"),
      v.literal("loan_returned")
    ),
  },
  handler: async (ctx, args) => {
    const webhookUrl = process.env.N8N_WEBHOOK_URL;
    const webhookSecret = process.env.N8N_WEBHOOK_SECRET;

    const payload = await ctx.runQuery(
      internal.automation.getMinimalNotificationContext,
      { loanId: args.loanId, eventType: args.eventType }
    );
    if (!payload) return;

    if (!webhookUrl || !webhookSecret) {
      await ctx.runMutation(internal.automation.recordAutomationEvent, {
        idempotencyKey: `${args.deliveryId}:unconfigured`,
        loanId: args.loanId,
        eventType: args.eventType,
        status: "failed",
        summary: "Notification skipped: n8n webhook env vars not configured",
        workflowName: "01-request-notification",
        errorDetail: "Missing N8N_WEBHOOK_URL or N8N_WEBHOOK_SECRET in Convex env",
      });
      return;
    }

    const rawBody = JSON.stringify({
      deliveryId: args.deliveryId,
      ...payload,
    });

    const maxAttempts = 3;
    let lastError = "Unknown error";

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const { timestamp, signature } = await signWebhookPayload(
          rawBody,
          webhookSecret
        );
        const res = await fetch(webhookUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-LendLoop-Timestamp": timestamp,
            "X-LendLoop-Signature": signature,
            "X-LendLoop-Delivery-Id": args.deliveryId,
          },
          body: rawBody,
        });

        if (res.ok) {
          await ctx.runMutation(internal.automation.recordAutomationEvent, {
            idempotencyKey: `${args.deliveryId}:dispatched`,
            loanId: args.loanId,
            eventType: args.eventType,
            status: "dispatched",
            summary: `${args.eventType.replace("_", " ")} dispatched to n8n`,
            workflowName: "01-request-notification",
          });
          return;
        }

        lastError = `HTTP ${res.status}`;
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          break; // Do not retry non-transient client/auth rejections
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }

      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt - 1)));
      }
    }

    await ctx.runMutation(internal.automation.recordAutomationEvent, {
      idempotencyKey: `${args.deliveryId}:failed`,
      loanId: args.loanId,
      eventType: args.eventType,
      status: "failed",
      summary: `Notification delivery failed after ${maxAttempts} attempts`,
      workflowName: "01-request-notification",
      errorDetail: lastError,
    });
  },
});
