export const BOARD_PAGE_SIZE = 20;
export const BOARD_MAX_PAGE_SIZE = 50;
export const BOARD_REFRESH_MS = 4000;
export const BOARD_SUMMARY_REFRESH_MS = 15000;

export type BoardPage<T> = { items: T[]; more: boolean };

export function mergeBoardItems<T extends { id: string }>(previous: T[], next: T[]): T[] {
  const rows = new Map(previous.map(item => [item.id, item]));
  for (const item of next) rows.set(item.id, item);
  return [...rows.values()];
}

// Refresh all currently loaded rows, rather than appending a second first page.
// A bounded page size satisfies the existing RPC's 51-row maximum (including lookahead).
export async function refreshBoardPages<T extends { id: string }>(
  loaded: number,
  readPage: (offset: number, limit: number) => Promise<BoardPage<T>>,
): Promise<BoardPage<T>> {
  const target = Math.min(10000, Math.max(BOARD_PAGE_SIZE, loaded));
  let offset = 0;
  let items: T[] = [];
  let more = false;
  do {
    const page = await readPage(offset, Math.min(BOARD_MAX_PAGE_SIZE, target - offset));
    items = mergeBoardItems(items, page.items);
    offset += page.items.length;
    more = page.more;
    if (!page.items.length) break;
  } while (more && offset < target);
  return { items, more };
}
