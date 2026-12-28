import type { DiscordRouteType } from '@fireside/shared';
import type {
  DiaryPostPayload,
  KcPostPayload,
  LevelPostPayload,
  PbPostPayload,
  PostPayload,
  QuestPostPayload,
} from './queue.js';

// The plugin sends up to an hour of play at once, so several milestones often
// arrive together. The sender puts those of one account and channel in one
// post (docs/discord.md). Each keeps its own row in the outbox: they are only
// combined when they are sent.

/** The route types whose posts are combined. Drops, purples and pets never are. */
export const MILESTONE_TYPES = [
  'level_up',
  'kc_milestone',
  'personal_best',
  'quest',
  'diary',
] as const satisfies readonly DiscordRouteType[];

/** Milestones are sent once no new one has arrived for this long: a sync can be several requests. */
export const MILESTONE_QUIET_MS = 30_000;
/** But they never wait longer than this for more. */
export const MILESTONE_MAX_WAIT_MS = 2 * 60_000;

export type MilestonePayload =
  LevelPostPayload | KcPostPayload | PbPostPayload | QuestPostPayload | DiaryPostPayload;

/** Several kinds of milestones in one post. Made when sending, never stored. */
export interface MilestonesPayload {
  kind: 'milestones';
  /** When the latest one happened. */
  occurredAt: string;
  personalBests: PbPostPayload[];
  killCounts: KcPostPayload[];
  levels: LevelPostPayload['levels'];
  quests: string[];
  diaries: DiaryPostPayload['diaries'];
}

/** What a post can show: one outbox row, or several milestones together. */
export type PostContent = PostPayload | MilestonesPayload;

/** One entry per key, in the order the keys first came; `better` picks between two. */
function bestPerKey<T>(
  entries: readonly T[],
  keyOf: (entry: T) => string,
  better: (next: T, current: T) => boolean = () => false,
): T[] {
  const best = new Map<string, T>();
  for (const entry of entries) {
    const key = keyOf(entry);
    const current = best.get(key);
    if (current === undefined || better(entry, current)) best.set(key, entry);
  }
  return [...best.values()];
}

/**
 * One post for milestones of the same account, oldest first: the fastest time
 * per boss and team size, and the highest kill count per boss and level per
 * skill. When one kind is left that has its own layout for it, that is used.
 */
export function combineMilestones(
  payloads: readonly [MilestonePayload, ...MilestonePayload[]],
): MilestonePayload | MilestonesPayload {
  const ofKind = <K extends MilestonePayload['kind']>(kind: K) =>
    payloads.filter(
      (payload): payload is Extract<MilestonePayload, { kind: K }> => payload.kind === kind,
    );
  const occurredAt = payloads.reduce(
    (latest, payload) =>
      Date.parse(payload.occurredAt) > Date.parse(latest) ? payload.occurredAt : latest,
    payloads[0].occurredAt,
  );
  const personalBests = bestPerKey(
    ofKind('personal_best'),
    // An unknown team size looks the same as solo in a post.
    ({ boss, teamSize }) => `${String(teamSize ?? 1)}:${boss}`,
    (next, current) => next.seconds < current.seconds,
  );
  const killCounts = bestPerKey(
    ofKind('kc_milestone'),
    ({ boss }) => boss,
    (next, current) => next.killCount > current.killCount,
  );
  const levels = bestPerKey(
    ofKind('level_up').flatMap((payload) => payload.levels),
    ({ skill }) => skill,
    (next, current) => next.level > current.level,
  );
  const quests = [...new Set(ofKind('quest').flatMap((payload) => payload.quests))];
  const diaries = bestPerKey(
    ofKind('diary').flatMap((payload) => payload.diaries),
    ({ region, tier }) => `${region}:${tier}`,
  );

  const kinds = [personalBests, killCounts, levels, quests, diaries].filter(
    (entries) => entries.length > 0,
  ).length;
  if (kinds === 1) {
    const [personalBest] = personalBests;
    const [killCount] = killCounts;
    if (personalBest && personalBests.length === 1) return personalBest;
    if (killCount && killCounts.length === 1) return killCount;
    if (levels.length > 0) return { kind: 'level_up', occurredAt, levels };
    if (quests.length > 0) return { kind: 'quest', occurredAt, quests };
    if (diaries.length > 0) return { kind: 'diary', occurredAt, diaries };
  }
  return { kind: 'milestones', occurredAt, personalBests, killCounts, levels, quests, diaries };
}
