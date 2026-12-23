import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import {
  requireAdmin,
  requireAuthUser,
  requireAuthUserOrCreate,
} from "./lib/auth";
import {
  assertCanDecideLoan,
  assertCanMarkReturned,
  assertCanRequestLoan,
  canViewAllLoans,
  computeDaysOverdue,
  type LoanRecord,
} from "./lib/rbac";

function todayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function toLoanRecord(doc: Doc<"loans">): LoanRecord {
  return {
    _id: doc._id,
    toolId: doc.toolId,
    ownerId: doc.ownerId,
    borrowerId: doc.borrowerId,
    startDate: doc.startDate,
    endDate: doc.endDate,
    status: doc.status,
  };
}

async function hydrateLoans(
  ctx: { db: any },
  loans: Doc<"loans">[],
  includeContacts: boolean
) {
  const toolIds = Array.from(new Set(loans.map((l) => l.toolId)));
  const userIds = Array.from(
    new Set(loans.flatMap((l) => [l.ownerId, l.borrowerId]))
  );

  const [tools, users, eventsPerLoan] = await Promise.all([
    Promise.all(toolIds.map((id) => ctx.db.get(id) as Promise<Doc<"tools"> | null>)),
    Promise.all(userIds.map((id) => ctx.db.get(id) as Promise<Doc<"users"> | null>)),
    Promise.all(
      loans.map(
        (l) =>
          ctx.db
            .query("automationEvents")
            .withIndex("by_loan", (q: any) => q.eq("loanId", l._id))
            .order("desc")
            .take(3) as Promise<Doc<"automationEvents">[]>
      )
    ),
  ]);

  const toolMap = new Map(
    tools.filter((t): t is Doc<"tools"> => t !== null).map((t) => [t._id, t])
  );
  const userMap = new Map(
    users.filter((u): u is Doc<"users"> => u !== null).map((u) => [u._id, u])
  );
  const today = todayIsoUtc();

  return loans
    .map((loan, idx) => {
      const tool = toolMap.get(loan.toolId);
      const owner = userMap.get(loan.ownerId);
      const borrower = userMap.get(loan.borrowerId);
      const daysOverdue =
        loan.status === "approved" ? computeDaysOverdue(loan.endDate, today) : 0;

      return {
        id: loan._id,
        toolId: loan.toolId,
        toolName: tool?.name ?? "Removed tool",
        toolCategory: tool?.category ?? "other",
        ownerDisplayName: owner?.displayName ?? "Neighbor",
        ownerIsTrusted: owner?.isTrustedLender ?? false,
        borrowerDisplayName: borrower?.displayName ?? "Neighbor",
        ...(includeContacts
          ? {
              ownerEmail: owner?.email ?? null,
              borrowerEmail: borrower?.email ?? null,
            }
          : {}),
        startDate: loan.startDate,
        endDate: loan.endDate,
        status: loan.status,
        note: loan.note ?? null,
        daysOverdue,
        reminderCount: loan.reminderCount,
        returnedAt: loan.returnedAt ?? null,
        createdAt: loan.createdAt,
        recentAutomation: eventsPerLoan[idx].map((ev) => ({
          id: ev._id,
          eventType: ev.eventType,
          status: ev.status,
          summary: ev.summary,
          createdAt: ev.createdAt,
        })),
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

export const listMyRequests = query({
  args: {},
  handler: async (ctx) => {
    const actor = await requireAuthUser(ctx);
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", actor._id))
      .collect();
    return hydrateLoans(ctx, loans, false);
  },
});

export const listIncomingRequests = query({
  args: {},
  handler: async (ctx) => {
    const actor = await requireAuthUser(ctx);
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_owner", (q) => q.eq("ownerId", actor._id))
      .collect();
    return hydrateLoans(ctx, loans, false);
  },
});

export const listAllLoansAdmin = query({
  args: {},
  handler: async (ctx) => {
    const admin = await requireAdmin(ctx);
    if (!canViewAllLoans({ id: admin._id, role: admin.role })) {
      throw new ConvexError("FORBIDDEN: Admin role required.");
    }
    const loans = await ctx.db.query("loans").collect();
    return hydrateLoans(ctx, loans, true);
  },
});

export const requestLoan = mutation({
  args: {
    toolId: v.id("tools"),
    startDate: v.string(),
    endDate: v.string(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await requireAuthUserOrCreate(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (!tool) {
      throw new ConvexError("NOT_FOUND: Tool not found.");
    }

    const existingLoans = await ctx.db
      .query("loans")
      .withIndex("by_tool", (q) => q.eq("toolId", args.toolId))
      .collect();

    try {
      assertCanRequestLoan({
        actor: { id: actor._id, role: actor.role },
        tool: {
          _id: tool._id,
          name: tool.name,
          category: tool.category,
          condition: tool.condition,
          description: tool.description,
          ownerId: tool.ownerId,
          isActive: tool.isActive,
        },
        startDate: args.startDate,
        endDate: args.endDate,
        existingLoans: existingLoans.map(toLoanRecord),
      });
    } catch (err) {
      throw new ConvexError(err instanceof Error ? err.message : "Invalid loan request.");
    }

    const now = Date.now();
    const note = args.note?.trim().slice(0, 240);
    const loanId: Id<"loans"> = await ctx.db.insert("loans", {
      toolId: tool._id,
      ownerId: tool.ownerId,
      borrowerId: actor._id,
      startDate: args.startDate,
      endDate: args.endDate,
      status: "pending",
      note: note || undefined,
      reminderCount: 0,
      createdAt: now,
      updatedAt: now,
    });

    const deliveryId = `req:${loanId}:created:${now}`;
    await ctx.scheduler.runAfter(0, internal.automation.dispatchRequestNotification, {
      deliveryId,
      loanId,
      eventType: "request_created",
    });

    return { loanId };
  },
});

export const decideLoan = mutation({
  args: {
    loanId: v.id("loans"),
    decision: v.union(v.literal("approved"), v.literal("declined")),
  },
  handler: async (ctx, args) => {
    const actor = await requireAuthUser(ctx);
    const loan = await ctx.db.get(args.loanId);
    if (!loan) {
      throw new ConvexError("NOT_FOUND: Loan request not found.");
    }

    const existingLoans = await ctx.db
      .query("loans")
      .withIndex("by_tool", (q) => q.eq("toolId", loan.toolId))
      .collect();

    try {
      assertCanDecideLoan({
        actor: { id: actor._id, role: actor.role },
        loan: toLoanRecord(loan),
        decision: args.decision,
        existingLoans: existingLoans.map(toLoanRecord),
      });
    } catch (err) {
      throw new ConvexError(err instanceof Error ? err.message : "Cannot update loan.");
    }

    const now = Date.now();
    await ctx.db.patch(args.loanId, {
      status: args.decision,
      updatedAt: now,
    });

    const eventType =
      args.decision === "approved" ? "request_approved" : "request_declined";
    const deliveryId = `req:${args.loanId}:${args.decision}:${now}`;
    await ctx.scheduler.runAfter(0, internal.automation.dispatchRequestNotification, {
      deliveryId,
      loanId: args.loanId,
      eventType,
    });

    return { loanId: args.loanId, status: args.decision };
  },
});

export const markLoanReturned = mutation({
  args: {
    loanId: v.id("loans"),
  },
  handler: async (ctx, args) => {
    const actor = await requireAuthUser(ctx);
    const loan = await ctx.db.get(args.loanId);
    if (!loan) {
      throw new ConvexError("NOT_FOUND: Loan not found.");
    }

    try {
      assertCanMarkReturned({ id: actor._id, role: actor.role }, toLoanRecord(loan));
    } catch (err) {
      throw new ConvexError(err instanceof Error ? err.message : "Cannot mark returned.");
    }

    const now = Date.now();
    await ctx.db.patch(args.loanId, {
      status: "returned",
      returnedAt: now,
      updatedAt: now,
    });

    const deliveryId = `req:${args.loanId}:returned:${now}`;
    await ctx.scheduler.runAfter(0, internal.automation.dispatchRequestNotification, {
      deliveryId,
      loanId: args.loanId,
      eventType: "loan_returned",
    });

    return { loanId: args.loanId, status: "returned" as const };
  },
});
