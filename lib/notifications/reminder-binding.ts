import { isServiceType, type ServiceType } from "../services/catalog.ts";
import { isUuid } from "../services/check-in.ts";

/** Consent and a task binding are separate: `none` retains consent without
 * selecting a service. A rejected formal target never becomes an admin test.
 */
export type ReminderTarget =
  | { mode: "none" }
  | { mode: "formal"; serviceType: ServiceType; checkInId: string }
  | { mode: "admin-test"; serviceType: ServiceType }
  | { mode: "rehearsal"; rehearsalId: string };

export type ConfirmedReminderBinding = {
  mode: "formal" | "admin-test" | "rehearsal";
  serviceType: ServiceType;
  serviceDate: string;
  checkInId: string | null;
  rehearsalId: string | null;
  // Rehearsals keep their existing manual-end lifecycle, without a new TTL.
  expiresAt: string | null;
};

export type ReminderBindingOutcome = "bound" | "disabled" | "blocked" | "conflict" | "denied";
export type ReminderBindingAcknowledgement = {
  outcome: ReminderBindingOutcome;
  enabled: boolean;
  revision: number;
  intentId: string;
  binding: ConfirmedReminderBinding | null;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function exactKeys(value: Record<string, unknown>, keys: string[]) {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every(key => keys.includes(key));
}

function uuid(value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && isUuid(value);
}

/** Used by the HTTP boundary too; unexpected identity fields fail closed. */
export function parseReminderTarget(value: unknown): ReminderTarget | null {
  const target = record(value);
  if (!target) return null;
  if (target.mode === "none" && exactKeys(target, ["mode"])) return { mode: "none" };
  if (target.mode === "formal" && exactKeys(target, ["mode", "serviceType", "checkInId"])
      && typeof target.serviceType === "string" && isServiceType(target.serviceType) && uuid(target.checkInId)) {
    return { mode: "formal", serviceType: target.serviceType, checkInId: target.checkInId.toLowerCase() };
  }
  if (target.mode === "admin-test" && exactKeys(target, ["mode", "serviceType"])
      && typeof target.serviceType === "string" && isServiceType(target.serviceType)) {
    return { mode: "admin-test", serviceType: target.serviceType };
  }
  if (target.mode === "rehearsal" && exactKeys(target, ["mode", "rehearsalId"]) && uuid(target.rehearsalId)) {
    return { mode: "rehearsal", rehearsalId: target.rehearsalId.toLowerCase() };
  }
  return null;
}

export function resolveReminderTarget(input: {
  serviceType: string; checkInId: string; adminTestService?: string;
  rehearsalMode?: boolean; rehearsalId?: string;
}): ReminderTarget {
  if (input.rehearsalMode) {
    return parseReminderTarget({ mode: "rehearsal", rehearsalId: input.rehearsalId }) ?? { mode: "none" };
  }
  // A partial/stale formal record must be corrected, never interpreted as
  // permission to use the administrator's unrelated timeline selection.
  if (input.checkInId || input.serviceType) {
    return parseReminderTarget({ mode: "formal", serviceType: input.serviceType, checkInId: input.checkInId }) ?? { mode: "none" };
  }
  return parseReminderTarget({ mode: "admin-test", serviceType: input.adminTestService }) ?? { mode: "none" };
}

export function reminderTargetKey(target: ReminderTarget): string {
  switch (target.mode) {
    case "formal": return `formal:${target.serviceType}:${target.checkInId}`;
    case "admin-test": return `admin-test:${target.serviceType}`;
    case "rehearsal": return `rehearsal:${target.rehearsalId}`;
    case "none": return "none";
  }
}

function validServiceDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value;
}

function validExpiry(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}

export function parseConfirmedReminderBinding(value: unknown): ConfirmedReminderBinding | null {
  const binding = record(value);
  if (!binding || typeof binding.serviceType !== "string" || !isServiceType(binding.serviceType)
      || !validServiceDate(binding.serviceDate)) return null;
  const base = { serviceType: binding.serviceType, serviceDate: binding.serviceDate };
  if (binding.mode === "formal" && uuid(binding.checkInId) && binding.rehearsalId === null && validExpiry(binding.expiresAt)) {
    return { ...base, mode: "formal", checkInId: binding.checkInId.toLowerCase(), rehearsalId: null, expiresAt: binding.expiresAt };
  }
  if (binding.mode === "admin-test" && binding.checkInId === null && binding.rehearsalId === null && validExpiry(binding.expiresAt)) {
    return { ...base, mode: "admin-test", checkInId: null, rehearsalId: null, expiresAt: binding.expiresAt };
  }
  if (binding.mode === "rehearsal" && binding.checkInId === null && uuid(binding.rehearsalId) && binding.expiresAt === null) {
    return { ...base, mode: "rehearsal", checkInId: null, rehearsalId: binding.rehearsalId.toLowerCase(), expiresAt: null };
  }
  return null;
}

export function bindingMatchesTarget(target: ReminderTarget, binding: ConfirmedReminderBinding | null, now = Date.now()): boolean {
  if (target.mode === "none") return binding === null;
  if (!binding || target.mode !== binding.mode) return false;
  if (binding.expiresAt !== null && Date.parse(binding.expiresAt) <= now) return false;
  if (target.mode === "rehearsal") return binding.rehearsalId === target.rehearsalId.toLowerCase();
  if (target.serviceType !== binding.serviceType) return false;
  return target.mode === "admin-test" || binding.checkInId === target.checkInId.toLowerCase();
}
