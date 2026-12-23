/**
 * Pure domain, RBAC, date-validation, and data-minimization rules.
 * Kept free of Convex runtime globals so every authorization and state transition
 * rule can be exhaustively unit-tested without mocking the database.
 */

export type UserRole = "user" | "admin";
export type ToolCategory =
  | "power-tools"
  | "garden"
  | "kitchen"
  | "camping"
  | "diy-auto"
  | "other";
export type ToolCondition = "like-new" | "good" | "fair";
export type LoanStatus = "pending" | "approved" | "declined" | "returned";

export interface Actor {
  id: string;
  role: UserRole;
}

export interface ToolRecord {
  _id: string;
  name: string;
  category: ToolCategory;
  condition: ToolCondition;
  description: string;
  ownerId: string;
  isActive: boolean;
}

export interface PublicToolProjection {
  id: string;
  name: string;
  category: ToolCategory;
}

export interface LoanRecord {
  _id: string;
  toolId: string;
  ownerId: string;
  borrowerId: string;
  startDate: string;
  endDate: string;
  status: LoanStatus;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function validateDateRange(startDate: string, endDate: string): void {
  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
    throw new Error("Dates must be valid calendar dates in YYYY-MM-DD format.");
  }
  if (endDate < startDate) {
    throw new Error("End date must be on or after start date.");
  }
}

export function datesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string
): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

/**
 * Data minimization for unauthenticated public board:
 * returns ONLY tool id, name, and category — never ownerId, owner name, email, or notes.
 */
export function toPublicToolProjection(tool: ToolRecord): PublicToolProjection {
  return {
    id: tool._id,
    name: tool.name,
    category: tool.category,
  };
}

/**
 * Resolve role strictly server-side from verified JWT claim or server ADMIN_EMAILS allowlist.
 * Client-supplied role arguments are never accepted.
 */
export function resolveServerRole(params: {
  jwtRole?: unknown;
  email: string;
  adminEmailsEnv?: string;
}): UserRole {
  if (params.jwtRole === "admin") {
    return "admin";
  }
  const allowlist = (params.adminEmailsEnv ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (allowlist.includes(params.email.trim().toLowerCase())) {
    return "admin";
  }
  return "user";
}

export function canEditTool(actor: Actor, toolOwnerId: string): boolean {
  return actor.id === toolOwnerId;
}

export function canDeleteTool(actor: Actor, toolOwnerId: string): boolean {
  return actor.role === "admin" || actor.id === toolOwnerId;
}

export function canManageTrustedLender(actor: Actor): boolean {
  return actor.role === "admin";
}

export function canViewAllLoans(actor: Actor): boolean {
  return actor.role === "admin";
}

export function assertCanRequestLoan(params: {
  actor: Actor;
  tool: ToolRecord;
  startDate: string;
  endDate: string;
  existingLoans: LoanRecord[];
}): void {
  const { actor, tool, startDate, endDate, existingLoans } = params;
  if (!tool.isActive) {
    throw new Error("This tool listing is no longer active.");
  }
  if (actor.id === tool.ownerId) {
    throw new Error("You cannot request to borrow your own tool.");
  }
  validateDateRange(startDate, endDate);

  const conflict = existingLoans.find(
    (loan) =>
      loan.toolId === tool._id &&
      loan.status === "approved" &&
      datesOverlap(startDate, endDate, loan.startDate, loan.endDate)
  );
  if (conflict) {
    throw new Error(
      `Tool is already booked from ${conflict.startDate} through ${conflict.endDate}.`
    );
  }
}

export function assertCanDecideLoan(params: {
  actor: Actor;
  loan: LoanRecord;
  decision: "approved" | "declined";
  existingLoans: LoanRecord[];
}): void {
  const { actor, loan, decision, existingLoans } = params;
  if (actor.id !== loan.ownerId) {
    throw new Error("FORBIDDEN: Only the tool owner can approve or decline borrow requests.");
  }
  if (loan.status !== "pending") {
    throw new Error(`Cannot change a loan that is already ${loan.status}.`);
  }
  if (decision === "approved") {
    const conflict = existingLoans.find(
      (other) =>
        other._id !== loan._id &&
        other.toolId === loan.toolId &&
        other.status === "approved" &&
        datesOverlap(loan.startDate, loan.endDate, other.startDate, other.endDate)
    );
    if (conflict) {
      throw new Error(
        `Approving would overlap an existing approved loan (${conflict.startDate} to ${conflict.endDate}).`
      );
    }
  }
}

export function assertCanMarkReturned(actor: Actor, loan: LoanRecord): void {
  if (actor.id !== loan.ownerId && actor.id !== loan.borrowerId) {
    throw new Error("FORBIDDEN: Only the lender or borrower on this loan can mark it returned.");
  }
  if (loan.status !== "approved") {
    throw new Error("Only approved active loans can be marked as returned.");
  }
}

export function computeDaysOverdue(endDate: string, todayIso: string): number {
  if (!isValidIsoDate(endDate) || !isValidIsoDate(todayIso)) return 0;
  if (todayIso <= endDate) return 0;
  const endMs = Date.parse(`${endDate}T00:00:00.000Z`);
  const todayMs = Date.parse(`${todayIso}T00:00:00.000Z`);
  return Math.floor((todayMs - endMs) / 86_400_000);
}

export function buildReminderIdempotencyKey(loanId: string, todayIso: string): string {
  return `overdue:${loanId}:${todayIso}`;
}
