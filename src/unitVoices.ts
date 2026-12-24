import type { UnitKind } from "./unitCatalog";

/** `approach` sends unarmed units to where the enemy is; `work` is gathering and building. */
export type Order = "select" | "move" | "approach" | "attack" | "work";

/**
 * What each kind of unit may answer, as files in `assets/sounds/voices/`. Two at least for every
 * order, so that none is heard twice in a row. The Hornet and the Behemoth have no recorded lines
 * yet: their machinery answers. `docs/voices.md` lists the lines to record.
 */
export const REPLIES = {
  "scout-drone": {
    select: ["hey-there", "yo"],
    move: ["heading-out", "whee", "whee-hoo"],
    approach: ["enemy-spotted", "heading-out"],
    work: ["got-it", "heading-out"],
  },
  ghostrunner: {
    select: ["im-listening", "you-called"],
    move: ["swiftly", "like-a-ghost", "no-trace"],
    attack: ["consider-it-done", "watch-closely", "their-last-mistake", "death-walks-softly"],
  },
  hornet: {
    select: ["select-1", "select-2"],
    move: ["move-1", "move-2"],
    attack: ["attack-1", "attack-2"],
  },
  behemoth: {
    select: ["select-1", "select-2"],
    move: ["move-1", "move-2"],
    attack: ["attack-1", "attack-2"],
  },
} satisfies Record<UnitKind, Partial<Record<Order, readonly [string, string, ...string[]]>>>;

export const VOICE_FILES = [...new Set(Object.entries(REPLIES).flatMap(([kind, orders]) =>
  Object.values(orders).flat().map((line) => `${kind}-${line}`)))];

/** Seconds of quiet after a reply before the next one, and before another to the same kind of order. */
const QUIET = 1;
const QUIET_REPEAT = 4;

/** One of these, but not the last one again. */
export const pickAnother = <T>(choices: readonly T[], last: T | undefined) => {
  const others = choices.length > 1 ? choices.filter((choice) => choice !== last) : choices;
  return others[Math.floor(Math.random() * others.length)]!;
};

/** Decides who answers an order, with which line, and when they had better keep quiet. */
export class UnitVoices {
  private last?: { kind: UnitKind; order: Order; end: number };
  private readonly lastLine = new Map<UnitKind, string>();

  /**
   * The file that answers this order given now, or undefined for silence. `kinds` holds the kind of
   * every unit it went to, and `secondsOf` tells how long a file is, or undefined while it cannot play.
   */
  answer(order: Order, kinds: readonly UnitKind[], now: number, secondsOf: (file: string) => number | undefined) {
    const kind = mostCommon(kinds);
    const lines: readonly string[] | undefined = kind && (REPLIES[kind] as Partial<Record<Order, readonly string[]>>)[order];
    if (!kind || !lines) return undefined;
    if (this.last) {
      const { last } = this;
      // Players select and order in one motion, so an order does not wait for the reply to the selection.
      const waits = last.order !== "select" || order === "select";
      const repeats = order === "select" || order === last.order && kind === last.kind;
      if (waits && now < last.end + (repeats ? QUIET_REPEAT : QUIET)) return undefined;
    }
    const line = pickAnother(lines, this.lastLine.get(kind));
    const file = `${kind}-${line}`;
    const seconds = secondsOf(file);
    if (seconds === undefined) return undefined;
    this.last = { kind, order, end: now + seconds };
    this.lastLine.set(kind, line);
    return file;
  }
}

/** The first given wins a tie. */
const mostCommon = (kinds: readonly UnitKind[]) => {
  const counts = new Map<UnitKind, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return [...counts].reduce<[UnitKind, number] | undefined>(
    (most, entry) => most && most[1] >= entry[1] ? most : entry, undefined)?.[0];
};
