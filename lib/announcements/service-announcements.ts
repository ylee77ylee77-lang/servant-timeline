export type ServiceAnnouncement = {
  id: string;
  title: string;
  body: string;
  important: boolean;
  archived: boolean;
  expires_on: string | null;
  created_at: string;
  updated_at: string;
};
export type AnnouncementDraft = Pick<ServiceAnnouncement, "title" | "body" | "important"> & { expires_on: string };
export const ANNOUNCEMENT_SELECT = "id,title,body,important,archived,expires_on,created_at,updated_at";
export const ANNOUNCEMENT_REFRESH_MS = 15000;

export function taipeiDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (name: string) => parts.find(p => p.type === name)?.value;
  return part("year") + "-" + part("month") + "-" + part("day");
}

export function activeAnnouncements(rows: readonly ServiceAnnouncement[], today = taipeiDate()): ServiceAnnouncement[] {
  return [...new Map(rows.map(row => [row.id, row])).values()]
    .filter(row => !row.archived && (!row.expires_on || row.expires_on >= today))
    .sort((a, b) => Number(b.important) - Number(a.important) || b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id));
}
export function announcementValues(draft: AnnouncementDraft) {
  const title = draft.title.trim(), body = draft.body.trim(), expires_on = draft.expires_on || null;
  if (!title || Array.from(title).length > 80 || !body || Array.from(body).length > 1500) {
    throw new Error("請填寫公告標題（80 字內）及內容（1,500 字內）。");
  }
  const expiry = expires_on ? new Date(expires_on + "T00:00:00Z") : null;
  if (expires_on && (!/^\d{4}-\d{2}-\d{2}$/.test(expires_on) || !expiry || !Number.isFinite(expiry.getTime()) || expiry.toISOString().slice(0,10) !== expires_on)) {
    throw new Error("請確認到期日期。");
  }
  return { title, body, important: draft.important, expires_on };
}

/** One title per step; outgoing and incoming rows have the same height. */
export function announcementCarouselFrame(count: number, step: number): { current: number; previous: number | null } | null {
  if (count < 1) return null;
  const current = step % count;
  return { current, previous: count > 1 && step > 0 ? (current + count - 1) % count : null };
}
