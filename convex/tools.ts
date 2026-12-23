import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireAuthUser, requireAuthUserOrCreate } from "./lib/auth";
import {
  canDeleteTool,
  canEditTool,
  toPublicToolProjection,
} from "./lib/rbac";
import { toolCategoryValidator, toolConditionValidator } from "./schema";

function todayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Public read-only query for unauthenticated visitors.
 * Strictly enforces data minimization: returns ONLY { id, name, category }
 * for active tools that are not currently out on an approved loan.
 * No owner names, IDs, emails, or descriptions are exposed.
 */
export const listPublicAvailable = query({
  args: {},
  handler: async (ctx) => {
    const activeTools = await ctx.db
      .query("tools")
      .withIndex("by_active", (q) => q.eq("isActive", true))
      .collect();

    const approvedLoans = await ctx.db
      .query("loans")
      .withIndex("by_status", (q) => q.eq("status", "approved"))
      .collect();

    const today = todayIsoUtc();
    const currentlyLoanedToolIds = new Set(
      approvedLoans
        .filter((l) => l.startDate <= today)
        .map((l) => l.toolId)
    );

    return activeTools
      .filter((t) => !currentlyLoanedToolIds.has(t._id))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((t) =>
        toPublicToolProjection({
          _id: t._id,
          name: t.name,
          category: t.category,
          condition: t.condition,
          description: t.description,
          ownerId: t.ownerId,
          isActive: t.isActive,
        })
      );
  },
});

/**
 * Authenticated board listing all active tools with availability status
 * and optional category filter.
 */
export const listAllForMember = query({
  args: {
    category: v.optional(toolCategoryValidator),
  },
  handler: async (ctx, args) => {
    const actor = await requireAuthUser(ctx);

    const tools = args.category
      ? await ctx.db
          .query("tools")
          .withIndex("by_category_active", (q) =>
            q.eq("category", args.category!).eq("isActive", true)
          )
          .collect()
      : await ctx.db
          .query("tools")
          .withIndex("by_active", (q) => q.eq("isActive", true))
          .collect();

    const approvedLoans = await ctx.db
      .query("loans")
      .withIndex("by_status", (q) => q.eq("status", "approved"))
      .collect();

    const today = todayIsoUtc();
    const activeLoanByTool = new Map<string, { startDate: string; endDate: string }>();
    for (const loan of approvedLoans) {
      if (loan.startDate <= today) {
        activeLoanByTool.set(loan.toolId, {
          startDate: loan.startDate,
          endDate: loan.endDate,
        });
      }
    }

    const ownerIds = Array.from(new Set(tools.map((t) => t.ownerId)));
    const ownerMap = new Map(
      (await Promise.all(ownerIds.map((id) => ctx.db.get(id))))
        .filter((u): u is NonNullable<typeof u> => u !== null)
        .map((u) => [u._id, u])
    );

    return tools
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((t) => {
        const owner = ownerMap.get(t.ownerId);
        const currentLoan = activeLoanByTool.get(t._id) ?? null;
        return {
          id: t._id,
          name: t.name,
          category: t.category,
          condition: t.condition,
          description: t.description,
          ownerDisplayName: owner?.displayName ?? "Neighbor",
          ownerIsTrusted: owner?.isTrustedLender ?? false,
          isOwner: t.ownerId === actor._id,
          canRemove: canDeleteTool(
            { id: actor._id, role: actor.role },
            t.ownerId
          ),
          availability: currentLoan ? ("on-loan" as const) : ("available" as const),
          activeLoanEndDate: currentLoan?.endDate ?? null,
          createdAt: t.createdAt,
        };
      });
  },
});

export const listMyListings = query({
  args: {},
  handler: async (ctx) => {
    const actor = await requireAuthUser(ctx);
    const mine = await ctx.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", actor._id))
      .collect();

    return mine
      .filter((t) => t.isActive)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((t) => ({
        id: t._id,
        name: t.name,
        category: t.category,
        condition: t.condition,
        description: t.description,
        createdAt: t.createdAt,
      }));
  },
});

export const createTool = mutation({
  args: {
    name: v.string(),
    category: toolCategoryValidator,
    condition: toolConditionValidator,
    description: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await requireAuthUserOrCreate(ctx);
    const name = args.name.trim();
    const description = args.description.trim();

    if (name.length < 2 || name.length > 80) {
      throw new ConvexError("VALIDATION: Tool name must be 2–80 characters.");
    }
    if (description.length < 5 || description.length > 500) {
      throw new ConvexError("VALIDATION: Description must be 5–500 characters.");
    }

    const now = Date.now();
    const id = await ctx.db.insert("tools", {
      name,
      category: args.category,
      condition: args.condition,
      description,
      ownerId: actor._id,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });

    return { id };
  },
});

export const updateTool = mutation({
  args: {
    toolId: v.id("tools"),
    name: v.string(),
    category: toolCategoryValidator,
    condition: toolConditionValidator,
    description: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await requireAuthUser(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (!tool || !tool.isActive) {
      throw new ConvexError("NOT_FOUND: Tool listing not found.");
    }
    if (!canEditTool({ id: actor._id, role: actor.role }, tool.ownerId)) {
      throw new ConvexError("FORBIDDEN: You can only edit your own listings.");
    }

    const name = args.name.trim();
    const description = args.description.trim();
    if (name.length < 2 || name.length > 80) {
      throw new ConvexError("VALIDATION: Tool name must be 2–80 characters.");
    }
    if (description.length < 5 || description.length > 500) {
      throw new ConvexError("VALIDATION: Description must be 5–500 characters.");
    }

    await ctx.db.patch(args.toolId, {
      name,
      category: args.category,
      condition: args.condition,
      description,
      updatedAt: Date.now(),
    });

    return { id: args.toolId };
  },
});

/**
 * Soft-deletes a listing so historical loan records remain auditable.
 * Enforces RBAC server-side: owner may remove their own tool; admin may remove any tool.
 */
export const removeTool = mutation({
  args: {
    toolId: v.id("tools"),
  },
  handler: async (ctx, args) => {
    const actor = await requireAuthUser(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (!tool || !tool.isActive) {
      throw new ConvexError("NOT_FOUND: Tool listing not found.");
    }
    if (!canDeleteTool({ id: actor._id, role: actor.role }, tool.ownerId)) {
      throw new ConvexError(
        "FORBIDDEN: Only the listing owner or an admin can remove this listing."
      );
    }

    const activeLoans = await ctx.db
      .query("loans")
      .withIndex("by_tool", (q) => q.eq("toolId", args.toolId))
      .collect();
    if (activeLoans.some((l) => l.status === "approved")) {
      throw new ConvexError(
        "CONFLICT: Cannot remove a tool while an approved loan is active. Mark it returned first."
      );
    }

    await ctx.db.patch(args.toolId, {
      isActive: false,
      updatedAt: Date.now(),
    });

    return { removed: true, toolId: args.toolId };
  },
});
