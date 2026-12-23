"use client";

import { UserButton } from "@clerk/nextjs";
import { useMutation, useQuery } from "convex/react";
import {
  Check,
  Edit3,
  Plus,
  RotateCcw,
  Shield,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ToolCategory, ToolCondition } from "@convex/lib/rbac";
import {
  TOOL_CATEGORIES,
  TOOL_CONDITIONS,
  addDaysIso,
  categoryLabel,
  conditionLabel,
  todayIsoLocal,
} from "@/lib/categories";
import { AutomationBadge } from "./AutomationBadge";

type Tab = "browse" | "my-listings" | "my-requests" | "incoming" | "admin";

function StatusPill({
  status,
  daysOverdue = 0,
}: {
  status: string;
  daysOverdue?: number;
}) {
  if (status === "approved" && daysOverdue > 0) {
    return (
      <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-medium text-rose-800">
        Overdue ({daysOverdue}d)
      </span>
    );
  }
  const map: Record<string, string> = {
    available: "bg-emerald-100 text-emerald-800",
    "on-loan": "bg-amber-100 text-amber-800",
    pending: "bg-amber-100 text-amber-800",
    approved: "bg-teal-100 text-teal-800",
    declined: "bg-stone-200 text-stone-700",
    returned: "bg-emerald-100 text-emerald-800",
  };
  return (
    <span
      className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${map[status] ?? "bg-stone-100 text-stone-700"}`}
    >
      {status.replace("-", " ")}
    </span>
  );
}

export function MemberDashboard() {
  const syncCurrentUser = useMutation(api.users.syncCurrentUser);
  const me = useQuery(api.users.currentUser);

  const [tab, setTab] = useState<Tab>("browse");
  const [selectedCategory, setSelectedCategory] = useState<ToolCategory | "all">("all");
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Listing create/edit state
  const [editingToolId, setEditingToolId] = useState<Id<"tools"> | null>(null);
  const [toolName, setToolName] = useState("");
  const [toolCategory, setToolCategory] = useState<ToolCategory>("power-tools");
  const [toolCondition, setToolCondition] = useState<ToolCondition>("good");
  const [toolDesc, setToolDesc] = useState("");

  // Borrow request modal state
  const [borrowTarget, setBorrowTarget] = useState<{ id: Id<"tools">; name: string } | null>(null);
  const [startDate, setStartDate] = useState(() => todayIsoLocal());
  const [endDate, setEndDate] = useState(() => addDaysIso(todayIsoLocal(), 2));
  const [borrowNote, setBorrowNote] = useState("");

  useEffect(() => {
    void syncCurrentUser();
  }, [syncCurrentUser]);

  const allTools = useQuery(
    api.tools.listAllForMember,
    me ? { category: selectedCategory === "all" ? undefined : selectedCategory } : "skip"
  );
  const myListings = useQuery(api.tools.listMyListings, me ? {} : "skip");
  const myRequests = useQuery(api.loans.listMyRequests, me ? {} : "skip");
  const incoming = useQuery(api.loans.listIncomingRequests, me ? {} : "skip");
  const adminLoans = useQuery(
    api.loans.listAllLoansAdmin,
    me?.role === "admin" && tab === "admin" ? {} : "skip"
  );
  const adminLenders = useQuery(
    api.users.listLendersAdmin,
    me?.role === "admin" && tab === "admin" ? {} : "skip"
  );

  const createTool = useMutation(api.tools.createTool);
  const updateTool = useMutation(api.tools.updateTool);
  const removeTool = useMutation(api.tools.removeTool);
  const requestLoan = useMutation(api.loans.requestLoan);
  const decideLoan = useMutation(api.loans.decideLoan);
  const markReturned = useMutation(api.loans.markLoanReturned);
  const setTrustedLender = useMutation(api.users.setTrustedLender);

  const notify = (kind: "ok" | "err", text: string) => {
    setFeedback({ kind, text });
  };

  async function handleSaveTool(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      if (editingToolId) {
        await updateTool({
          toolId: editingToolId,
          name: toolName,
          category: toolCategory,
          condition: toolCondition,
          description: toolDesc,
        });
        notify("ok", "Listing updated.");
      } else {
        await createTool({
          name: toolName,
          category: toolCategory,
          condition: toolCondition,
          description: toolDesc,
        });
        notify("ok", "Tool listed on the neighborhood board.");
      }
      setEditingToolId(null);
      setToolName("");
      setToolDesc("");
      setToolCategory("power-tools");
      setToolCondition("good");
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Could not save listing.");
    }
  }

  async function handleBorrowSubmit(e: FormEvent) {
    e.preventDefault();
    if (!borrowTarget) return;
    setFeedback(null);
    try {
      await requestLoan({
        toolId: borrowTarget.id,
        startDate,
        endDate,
        note: borrowNote || undefined,
      });
      notify("ok", `Borrow request sent for ${borrowTarget.name}.`);
      setBorrowTarget(null);
      setBorrowNote("");
      setTab("my-requests");
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Could not submit request.");
    }
  }

  async function handleRemoveTool(toolId: Id<"tools">, name: string) {
    setFeedback(null);
    try {
      await removeTool({ toolId });
      notify("ok", `Removed "${name}".`);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Could not remove tool.");
    }
  }

  async function handleDecision(loanId: Id<"loans">, decision: "approved" | "declined") {
    setFeedback(null);
    try {
      await decideLoan({ loanId, decision });
      notify("ok", decision === "approved" ? "Request approved." : "Request declined.");
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Could not update request.");
    }
  }

  async function handleReturn(loanId: Id<"loans">) {
    setFeedback(null);
    try {
      await markReturned({ loanId });
      notify("ok", "Loan marked as returned.");
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Could not mark returned.");
    }
  }

  const pendingIncomingCount =
    incoming?.filter((l) => l.status === "pending").length ?? 0;

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-700 text-white">
              <Wrench className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-lg font-semibold tracking-tight">LendLoop</span>
                {me?.role === "admin" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">
                    <Shield className="h-3 w-3" /> Admin
                  </span>
                )}
                {me?.isTrustedLender && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800">
                    <ShieldCheck className="h-3 w-3" /> Trusted Lender
                  </span>
                )}
              </div>
              <p className="text-xs text-stone-500">
                Borrow what you need. Lend what you don&apos;t.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {me && (
              <span className="hidden text-sm text-stone-600 sm:inline">
                {me.displayName}
              </span>
            )}
            <UserButton />
          </div>
        </div>

        <nav className="mx-auto flex max-w-5xl gap-1 overflow-x-auto px-6">
          {(
            [
              { id: "browse", label: "All tools" },
              { id: "my-listings", label: `My listings (${myListings?.length ?? 0})` },
              { id: "my-requests", label: `My requests (${myRequests?.length ?? 0})` },
              {
                id: "incoming",
                label: `Incoming requests${pendingIncomingCount > 0 ? ` (${pendingIncomingCount})` : ""}`,
              },
              ...(me?.role === "admin" ? [{ id: "admin" as const, label: "Admin" }] : []),
            ] as { id: Tab; label: string }[]
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                setFeedback(null);
              }}
              className={`border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition ${
                tab === item.id
                  ? "border-teal-700 text-teal-800"
                  : "border-transparent text-stone-500 hover:text-stone-800"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        {feedback && (
          <div
            className={`mb-6 flex items-center justify-between rounded-lg border px-4 py-3 text-sm ${
              feedback.kind === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-rose-200 bg-rose-50 text-rose-900"
            }`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Dismiss message"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* TAB 1: BROWSE ALL TOOLS */}
        {tab === "browse" && (
          <section>
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategory("all")}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    selectedCategory === "all"
                      ? "bg-stone-900 text-white"
                      : "bg-white text-stone-600 ring-1 ring-stone-200 hover:bg-stone-100"
                  }`}
                >
                  All categories
                </button>
                {TOOL_CATEGORIES.map((cat) => (
                  <button
                    key={cat.value}
                    type="button"
                    onClick={() => setSelectedCategory(cat.value)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                      selectedCategory === cat.value
                        ? "bg-stone-900 text-white"
                        : "bg-white text-stone-600 ring-1 ring-stone-200 hover:bg-stone-100"
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setTab("my-listings")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-teal-800"
              >
                <Plus className="h-3.5 w-3.5" /> List a tool
              </button>
            </div>

            {allTools === undefined ? (
              <p className="text-sm text-stone-500">Loading tools...</p>
            ) : allTools.length === 0 ? (
              <div className="rounded-xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-500">
                No tools match this category yet.
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                {allTools.map((tool) => (
                  <article
                    key={tool.id}
                    className="flex flex-col justify-between rounded-xl border border-stone-200 bg-white p-5 shadow-xs"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-700">
                            {categoryLabel(tool.category)}
                          </span>
                          <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs text-stone-600">
                            {conditionLabel(tool.condition)}
                          </span>
                        </div>
                        <StatusPill status={tool.availability} />
                      </div>

                      <h3 className="mt-3 text-base font-semibold text-stone-900">
                        {tool.name}
                      </h3>
                      <p className="mt-1 text-sm text-stone-600">{tool.description}</p>
                    </div>

                    <div className="mt-4 flex items-center justify-between border-t border-stone-100 pt-3">
                      <div className="flex items-center gap-1.5 text-xs text-stone-500">
                        <span>Listed by {tool.ownerDisplayName}</span>
                        {tool.ownerIsTrusted && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-teal-50 px-2 py-0.5 font-medium text-teal-800">
                            <ShieldCheck className="h-3 w-3" /> Trusted
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        {!tool.isOwner && (
                          <button
                            type="button"
                            onClick={() =>
                              setBorrowTarget({ id: tool.id, name: tool.name })
                            }
                            className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800"
                          >
                            Request to borrow
                          </button>
                        )}
                        {tool.canRemove && me?.role === "admin" && !tool.isOwner && (
                          <button
                            type="button"
                            onClick={() => void handleRemoveTool(tool.id, tool.name)}
                            className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
                            title="Admin remove listing"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}

        {/* TAB 2: MY LISTINGS */}
        {tab === "my-listings" && (
          <section className="grid gap-8 lg:grid-cols-5">
            <form
              onSubmit={handleSaveTool}
              className="rounded-xl border border-stone-200 bg-white p-5 lg:col-span-2"
            >
              <h2 className="text-base font-semibold">
                {editingToolId ? "Edit your listing" : "List a tool to lend"}
              </h2>
              <div className="mt-4 space-y-3">
                <div>
                  <label className="block text-xs font-medium text-stone-700">
                    Tool name
                  </label>
                  <input
                    required
                    minLength={2}
                    maxLength={80}
                    value={toolName}
                    onChange={(e) => setToolName(e.target.value)}
                    placeholder="e.g., Cordless Impact Driver"
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-teal-700 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-stone-700">
                      Category
                    </label>
                    <select
                      value={toolCategory}
                      onChange={(e) => setToolCategory(e.target.value as ToolCategory)}
                      className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-2 text-sm"
                    >
                      {TOOL_CATEGORIES.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-stone-700">
                      Condition
                    </label>
                    <select
                      value={toolCondition}
                      onChange={(e) =>
                        setToolCondition(e.target.value as ToolCondition)
                      }
                      className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-2 text-sm"
                    >
                      {TOOL_CONDITIONS.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-700">
                    Short description
                  </label>
                  <textarea
                    required
                    rows={3}
                    minLength={5}
                    maxLength={500}
                    value={toolDesc}
                    onChange={(e) => setToolDesc(e.target.value)}
                    placeholder="Includes 2 batteries, charger, and carrying case."
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-teal-700 focus:outline-none"
                  />
                </div>

                <div className="flex gap-2 pt-1">
                  <button
                    type="submit"
                    className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
                  >
                    {editingToolId ? "Save changes" : "Publish tool"}
                  </button>
                  {editingToolId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingToolId(null);
                        setToolName("");
                        setToolDesc("");
                      }}
                      className="rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-700"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            </form>

            <div className="space-y-3 lg:col-span-3">
              <h2 className="text-base font-semibold">Your active listings</h2>
              {!myListings || myListings.length === 0 ? (
                <p className="rounded-xl border border-dashed border-stone-300 bg-white p-8 text-center text-sm text-stone-500">
                  You haven&apos;t listed any tools yet.
                </p>
              ) : (
                myListings.map((tool) => (
                  <div
                    key={tool.id}
                    className="flex items-start justify-between gap-4 rounded-xl border border-stone-200 bg-white p-4"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="font-medium text-stone-900">{tool.name}</h3>
                        <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-600">
                          {categoryLabel(tool.category)} · {conditionLabel(tool.condition)}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-stone-600">{tool.description}</p>
                    </div>
                    <div className="flex shrink-0 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingToolId(tool.id);
                          setToolName(tool.name);
                          setToolCategory(tool.category);
                          setToolCondition(tool.condition);
                          setToolDesc(tool.description);
                        }}
                        className="rounded-lg border border-stone-200 p-2 text-stone-600 hover:bg-stone-50"
                        title="Edit listing"
                      >
                        <Edit3 className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRemoveTool(tool.id, tool.name)}
                        className="rounded-lg border border-rose-200 p-2 text-rose-600 hover:bg-rose-50"
                        title="Delete listing"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {/* TAB 3: MY REQUESTS */}
        {tab === "my-requests" && (
          <section className="space-y-3">
            <h2 className="text-base font-semibold">Tools you requested to borrow</h2>
            {!myRequests || myRequests.length === 0 ? (
              <p className="rounded-xl border border-dashed border-stone-300 bg-white p-8 text-center text-sm text-stone-500">
                No borrow requests yet. Browse all tools to request one.
              </p>
            ) : (
              myRequests.map((loan) => (
                <div
                  key={loan.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-stone-200 bg-white p-4"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-medium">{loan.toolName}</h3>
                      <StatusPill status={loan.status} daysOverdue={loan.daysOverdue} />
                    </div>
                    <p className="mt-1 text-xs text-stone-500">
                      Lender: {loan.ownerDisplayName} · {loan.startDate} → {loan.endDate}
                    </p>
                    <AutomationBadge events={loan.recentAutomation} />
                  </div>
                  {loan.status === "approved" && (
                    <button
                      type="button"
                      onClick={() => void handleReturn(loan.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-100"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Mark returned
                    </button>
                  )}
                </div>
              ))
            )}
          </section>
        )}

        {/* TAB 4: INCOMING REQUESTS */}
        {tab === "incoming" && (
          <section className="space-y-3">
            <h2 className="text-base font-semibold">Incoming borrow requests</h2>
            {!incoming || incoming.length === 0 ? (
              <p className="rounded-xl border border-dashed border-stone-300 bg-white p-8 text-center text-sm text-stone-500">
                No incoming requests for your tools yet.
              </p>
            ) : (
              incoming.map((loan) => (
                <div
                  key={loan.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-stone-200 bg-white p-4"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-medium">{loan.toolName}</h3>
                      <StatusPill status={loan.status} daysOverdue={loan.daysOverdue} />
                    </div>
                    <p className="mt-1 text-xs text-stone-500">
                      Requested by {loan.borrowerDisplayName} · {loan.startDate} →{" "}
                      {loan.endDate}
                    </p>
                    {loan.note && (
                      <p className="mt-1 text-xs italic text-stone-600">
                        &ldquo;{loan.note}&rdquo;
                      </p>
                    )}
                    <AutomationBadge events={loan.recentAutomation} />
                  </div>

                  <div className="flex gap-2">
                    {loan.status === "pending" && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleDecision(loan.id, "approved")}
                          className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800"
                        >
                          <Check className="h-3.5 w-3.5" /> Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDecision(loan.id, "declined")}
                          className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
                        >
                          <X className="h-3.5 w-3.5" /> Decline
                        </button>
                      </>
                    )}
                    {loan.status === "approved" && (
                      <button
                        type="button"
                        onClick={() => void handleReturn(loan.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-100"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> Mark returned
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </section>
        )}

        {/* TAB 5: ADMIN PANEL */}
        {tab === "admin" && me?.role === "admin" && (
          <section className="space-y-8">
            <div>
              <h2 className="mb-3 text-base font-semibold">
                Lenders — Trusted Lender Badges
              </h2>
              <div className="space-y-2">
                {adminLenders?.map((u) => (
                  <div
                    key={u.id}
                    className="flex items-center justify-between rounded-xl border border-stone-200 bg-white px-4 py-3"
                  >
                    <div>
                      <p className="text-sm font-medium">
                        {u.displayName}{" "}
                        <span className="text-xs font-normal text-stone-500">
                          ({u.email})
                        </span>
                      </p>
                      <p className="text-xs text-stone-500">Role: {u.role}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void setTrustedLender({
                          userId: u.id,
                          isTrusted: !u.isTrustedLender,
                        })
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
                        u.isTrustedLender
                          ? "bg-teal-700 text-white"
                          : "border border-stone-300 text-stone-700 hover:bg-stone-100"
                      }`}
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      {u.isTrustedLender ? "Trusted Lender" : "Mark Trusted"}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h2 className="mb-3 text-base font-semibold">
                All Neighborhood Loans ({adminLoans?.length ?? 0})
              </h2>
              <div className="space-y-2">
                {adminLoans?.map((loan) => (
                  <div
                    key={loan.id}
                    className="rounded-xl border border-stone-200 bg-white p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{loan.toolName}</span>
                        <StatusPill status={loan.status} daysOverdue={loan.daysOverdue} />
                      </div>
                      <span className="text-xs text-stone-500">
                        {loan.startDate} → {loan.endDate} · Reminders: {loan.reminderCount}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-stone-500">
                      Lender: {loan.ownerDisplayName} · Borrower: {loan.borrowerDisplayName}
                    </p>
                    <AutomationBadge events={loan.recentAutomation} />
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}
      </main>

      {/* BORROW MODAL */}
      {borrowTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form
            onSubmit={handleBorrowSubmit}
            className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">
                Request &ldquo;{borrowTarget.name}&rdquo;
              </h3>
              <button type="button" onClick={() => setBorrowTarget(null)}>
                <X className="h-4 w-4 text-stone-500" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-stone-700">
                    Start date
                  </label>
                  <input
                    type="date"
                    required
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-stone-700">
                    End date
                  </label>
                  <input
                    type="date"
                    required
                    min={startDate}
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-700">
                  Optional note for lender
                </label>
                <input
                  maxLength={240}
                  value={borrowNote}
                  onChange={(e) => setBorrowNote(e.target.value)}
                  placeholder="Can pick up Saturday morning!"
                  className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBorrowTarget(null)}
                className="rounded-lg border border-stone-300 px-3.5 py-2 text-sm text-stone-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
              >
                Send request
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
