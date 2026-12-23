"use client";

import { SignInButton } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import { Lock, Wrench } from "lucide-react";
import { api } from "@convex/_generated/api";
import { categoryLabel } from "@/lib/categories";

export function PublicBoard() {
  const availableTools = useQuery(api.tools.listPublicAvailable);

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-700 text-white">
              <Wrench className="h-4 w-4" />
            </div>
            <div>
              <span className="text-lg font-semibold tracking-tight">LendLoop</span>
              <p className="text-xs text-stone-500">
                Borrow what you need. Lend what you don&apos;t.
              </p>
            </div>
          </div>

          <SignInButton mode="modal">
            <button
              type="button"
              className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-teal-800"
            >
              Sign in to lend or borrow
            </button>
          </SignInButton>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-12">
        <section className="mb-10 max-w-2xl">
          <h1 className="text-3xl font-semibold tracking-tight text-stone-900">
            Borrow what you need. Lend what you don&apos;t.
          </h1>
          <p className="mt-3 text-base text-stone-600">
            A neighborhood tool-lending board where neighbors share rarely used gear.
            For member privacy, only tool names and categories appear publicly—sign in
            to view descriptions, request dates, or list your own tools.
          </p>
          <div className="mt-6">
            <SignInButton mode="modal">
              <button
                type="button"
                className="rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-teal-800"
              >
                Sign in to lend or borrow
              </button>
            </SignInButton>
          </div>
        </section>

        <section>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-stone-500">
              Currently Available in the Neighborhood
            </h2>
            <span className="inline-flex items-center gap-1.5 text-xs text-stone-500">
              <Lock className="h-3.5 w-3.5" />
              Read-only · Owner details hidden
            </span>
          </div>

          {availableTools === undefined ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-24 animate-pulse rounded-xl border border-stone-200 bg-white p-4"
                />
              ))}
            </div>
          ) : availableTools.length === 0 ? (
            <div className="rounded-xl border border-dashed border-stone-300 bg-white p-10 text-center">
              <p className="text-sm font-medium text-stone-700">
                No available tools listed yet.
              </p>
              <p className="mt-1 text-xs text-stone-500">
                Sign in to be the first neighbor to list a tool.
              </p>
            </div>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {availableTools.map((tool) => (
                <li
                  key={tool.id}
                  className="rounded-xl border border-stone-200 bg-white p-4 shadow-xs"
                >
                  <span className="inline-block rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-700">
                    {categoryLabel(tool.category)}
                  </span>
                  <h3 className="mt-2.5 text-base font-medium text-stone-900">
                    {tool.name}
                  </h3>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
