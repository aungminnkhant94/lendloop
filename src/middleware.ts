import { clerkMiddleware } from "@clerk/nextjs/server";

/**
 * Keeps `/` publicly accessible (serving the read-only LendLoop available-tools board
 * with strict data minimization) while ensuring Clerk session context is available
 * across all App Router routes and server calls.
 *
 * Authorization for all mutations and private queries is enforced inside Convex
 * functions (never solely in UI or middleware).
 */
export default clerkMiddleware();

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
