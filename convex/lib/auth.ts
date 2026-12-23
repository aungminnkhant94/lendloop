import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { resolveServerRole } from "./rbac";

export async function getOptionalAuthUser(
  ctx: QueryCtx | MutationCtx
): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;

  return await ctx.db
    .query("users")
    .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
    .unique();
}

export async function requireAuthUser(
  ctx: QueryCtx | MutationCtx
): Promise<Doc<"users">> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError("UNAUTHENTICATED: Please sign in to continue.");
  }
  const user = await ctx.db
    .query("users")
    .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
    .unique();
  if (!user) {
    throw new ConvexError(
      "USER_NOT_SYNCED: Account profile is initializing; please retry."
    );
  }
  return user;
}

export async function requireAuthUserOrCreate(
  ctx: MutationCtx
): Promise<Doc<"users">> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError("UNAUTHENTICATED: Please sign in to continue.");
  }

  const email = (identity.email ?? `${identity.subject}@users.lendloop.local`).toLowerCase();
  const displayName =
    identity.name ??
    identity.nickname ??
    identity.givenName ??
    email.split("@")[0] ??
    "Neighbor";

  const jwtRole = (identity as Record<string, unknown>).role;
  const role = resolveServerRole({
    jwtRole,
    email,
    adminEmailsEnv: process.env.ADMIN_EMAILS,
  });

  const existing = await ctx.db
    .query("users")
    .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
    .unique();

  const now = Date.now();
  if (existing) {
    if (
      existing.displayName !== displayName ||
      existing.email !== email ||
      existing.role !== role
    ) {
      await ctx.db.patch(existing._id, {
        displayName,
        email,
        role,
        updatedAt: now,
      });
      return (await ctx.db.get(existing._id))!;
    }
    return existing;
  }

  const userId = await ctx.db.insert("users", {
    clerkId: identity.subject,
    displayName,
    email,
    role,
    isTrustedLender: false,
    createdAt: now,
    updatedAt: now,
  });

  return (await ctx.db.get(userId))!;
}

export async function requireAdmin(
  ctx: QueryCtx | MutationCtx
): Promise<Doc<"users">> {
  const user = await requireAuthUser(ctx);
  if (user.role !== "admin") {
    throw new ConvexError("FORBIDDEN: Admin privileges required.");
  }
  return user;
}
