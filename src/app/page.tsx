"use client";

import { SignedIn, SignedOut } from "@clerk/nextjs";
import { Wrench } from "lucide-react";
import { MemberDashboard } from "@/components/MemberDashboard";
import { isAppConfigured } from "@/components/Providers";
import { PublicBoard } from "@/components/PublicBoard";

export default function HomePage() {
  if (!isAppConfigured()) {
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-16 text-stone-900">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-700 text-white">
            <Wrench className="h-4 w-4" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">LendLoop</h1>
        </div>
        <p className="mt-2 text-sm text-stone-600">
          Borrow what you need. Lend what you don&apos;t.
        </p>
        <div className="mt-6 rounded-xl border border-stone-200 bg-white p-5 text-sm text-stone-700">
          <p className="font-medium text-stone-900">Local setup required</p>
          <p className="mt-1">
            Configure <code className="rounded bg-stone-100 px-1">NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY</code>,{" "}
            <code className="rounded bg-stone-100 px-1">CLERK_SECRET_KEY</code>, and{" "}
            <code className="rounded bg-stone-100 px-1">NEXT_PUBLIC_CONVEX_URL</code> in{" "}
            <code className="rounded bg-stone-100 px-1">.env.local</code> (see{" "}
            <code className="rounded bg-stone-100 px-1">README.md</code>).
          </p>
        </div>
      </main>
    );
  }

  return (
    <>
      <SignedOut>
        <PublicBoard />
      </SignedOut>
      <SignedIn>
        <MemberDashboard />
      </SignedIn>
    </>
  );
}
