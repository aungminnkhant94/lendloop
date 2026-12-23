import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import {
  getOptionalAuthUser,
  requireAdmin,
  requireAuthUserOrCreate,
} from "./lib/auth";
import { canManageTrustedLender } from "./lib/rbac";

export const syncCurrentUser = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireAuthUserOrCreate(ctx);
    return {
      id: user._id,
      displayName: user.displayName,
      role: user.role,
      isTrustedLender: user.isTrustedLender,
    };
  },
});

export const currentUser = query({
  args: {},
  handler: async (ctx) => {
    const user = await getOptionalAuthUser(ctx);
    if (!user) return null;
    return {
      id: user._id,
      displayName: user.displayName,
      role: user.role,
      isTrustedLender: user.isTrustedLender,
    };
  },
});

export const listLendersAdmin = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await ctx.db.query("users").collect();
    return users
      .map((u) => ({
        id: u._id,
        displayName: u.displayName,
        email: u.email,
        role: u.role,
        isTrustedLender: u.isTrustedLender,
        createdAt: u.createdAt,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  },
});

export const setTrustedLender = mutation({
  args: {
    userId: v.id("users"),
    isTrusted: v.boolean(),
  },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);
    if (!canManageTrustedLender({ id: admin._id, role: admin.role })) {
      throw new ConvexError("FORBIDDEN: Admin role required.");
    }
    const target = await ctx.db.get(args.userId);
    if (!target) {
      throw new ConvexError("NOT_FOUND: Lender not found.");
    }
    await ctx.db.patch(args.userId, {
      isTrustedLender: args.isTrusted,
      updatedAt: Date.now(),
    });
    return { userId: args.userId, isTrustedLender: args.isTrusted };
  },
});
