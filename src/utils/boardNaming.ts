export const NEW_BOARD_ID = "__new__";

export interface BoardSummary {
  board_id: string;
  title: string;
  revision: number;
  element_count: number;
}

/**
 * Format local timestamp as `untitled-YYMMDD-HHMM`.
 */
export function formatUntitledBoardName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const yy = String(now.getFullYear()).slice(-2);
  const mm = pad(now.getMonth() + 1);
  const dd = pad(now.getDate());
  const hh = pad(now.getHours());
  const min = pad(now.getMinutes());
  return `untitled-${yy}${mm}${dd}-${hh}${min}`;
}

/**
 * Allocate a collision-free `untitled-YYMMDD-HHMM` name/ID against existing boards.
 * If another board already took the exact minute stamp, appends `-2`, `-3`, etc.
 */
export function allocateUntitledBoardName(
  existingBoards: readonly Pick<BoardSummary, "board_id" | "title">[],
  now: Date = new Date()
): string {
  const base = formatUntitledBoardName(now);
  const usedIds = new Set(existingBoards.map((b) => b.board_id));
  const usedTitles = new Set(existingBoards.map((b) => b.title));
  if (!usedIds.has(base) && !usedTitles.has(base)) {
    return base;
  }
  let suffix = 2;
  while (
    usedIds.has(`${base}-${suffix}`) ||
    usedTitles.has(`${base}-${suffix}`)
  ) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

export function getActiveElements(elements: readonly any[] | undefined): any[] {
  if (!Array.isArray(elements)) return [];
  return elements.filter((el) => el && !el.isDeleted);
}

export function normalizeElements(
  rawElements: any[],
  convertFn?: (els: any[], opts?: { regenerateIds?: boolean }) => any[]
): any[] {
  const active = getActiveElements(rawElements);
  if (active.length === 0) return [];
  const needsConvert = active.some(
    (el) => el.label !== undefined || el.versionNonce === undefined
  );
  if (!needsConvert || !convertFn) {
    return active;
  }
  try {
    return convertFn(active, { regenerateIds: false });
  } catch {
    const out: any[] = [];
    for (const el of active) {
      try {
        const converted = convertFn([el], {
          regenerateIds: false,
        });
        out.push(...converted);
      } catch {
        out.push(el);
      }
    }
    return out;
  }
}

export function computeSignature(elements: readonly any[], bg?: string): string {
  const active = getActiveElements(elements);
  return JSON.stringify({
    bg: bg || "#ffffff",
    els: active.map((el) => [
      el.id,
      el.type,
      Math.round((el.x ?? 0) * 10),
      Math.round((el.y ?? 0) * 10),
      Math.round((el.width ?? 0) * 10),
      Math.round((el.height ?? 0) * 10),
      Math.round((el.angle ?? 0) * 100),
      el.strokeColor,
      el.backgroundColor,
      el.fillStyle,
      el.strokeWidth,
      el.strokeStyle,
      el.text ?? "",
      el.fontSize ?? 0,
      el.containerId ?? null,
      el.startBinding?.elementId ?? null,
      el.endBinding?.elementId ?? null,
      el.points
        ? el.points.map((p: number[]) => [
            Math.round((p[0] ?? 0) * 10),
            Math.round((p[1] ?? 0) * 10),
          ])
        : null,
    ]),
  });
}
