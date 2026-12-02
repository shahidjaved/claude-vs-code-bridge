import type { GetRecentEventsParams, ToolResult } from '../../../shared/protocol.ts';
import { formatEvents, type EventRing } from '../events/ring.ts';
import type { HandlerContext } from '../util/vsc.ts';

const clock = (t: number): string => new Date(t).toTimeString().slice(0, 8);

export function getRecentEvents(ctx: HandlerContext, ring: EventRing, p: GetRecentEventsParams): ToolResult {
  const limit = Math.max(1, Math.min(p.limit ?? 100, 500));
  const since = p.since ?? Math.max(0, ring.latestSeq() - limit);
  const page = ring.since(since, { limit, ...(p.categories?.length ? { categories: p.categories } : {}), ...(p.all_folders ? {} : { folder: ctx.folder.name }) });
  return { text: formatEvents(page, clock, p.all_folders ? (e) => (e.folder ? `[${e.folder}] ` : '') : undefined) };
}
