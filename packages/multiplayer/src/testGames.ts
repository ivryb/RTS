import type { Seat, Setup, TickedGame, TickedMatch, TurnGame } from "./game";

const isRecord = (input: unknown): input is Record<string, unknown> =>
  typeof input === "object" && input !== null;

export interface NimTypes {
  Options: { stones: number; limitMs?: number };
  Command: { take: number };
  View: { stones: number; secret: number; turn: Seat };
  Event: never;
  Result: { winner: Seat };
}

export interface NimState {
  stones: number;
  limitMs?: number;
  seats: Seat[];
  secrets: Record<Seat, number>;
  turn: Seat;
  move: number;
}

const pass = (state: NimState): NimState => ({
  ...state,
  move: state.move + 1,
  turn: state.seats[(state.seats.indexOf(state.turn) + 1) % state.seats.length]!,
});

/** Take 1 to 3 stones in turn; whoever takes the last one wins. Each player has a secret number. */
export const nim: TurnGame<NimTypes, NimState> = {
  mode: "turns",
  version: 1,
  seats: { min: 2, max: 2 },
  parseOptions: (input) => isRecord(input) && typeof input.stones === "number"
    ? { stones: input.stones, limitMs: typeof input.limitMs === "number" ? input.limitMs : undefined }
    : undefined,
  parseCommand: (input) => isRecord(input) && typeof input.take === "number" ? { take: input.take } : undefined,
  start: ({ seed, seats, options }) => ({
    ...options,
    seats,
    secrets: Object.fromEntries(seats.map((seat) => [seat, seed * 100 + seat])),
    turn: seats[0]!,
    move: 1,
  }),
  apply(state, _seat, { take }) {
    if (take < 1 || take > Math.min(3, state.stones)) return { ok: false, reason: "bad-take" };
    const stones = state.stones - take;
    return { ok: true, state: stones === 0 ? { ...state, stones } : { ...pass(state), stones } };
  },
  view: (state, seat) => ({ stones: state.stones, secret: state.secrets[seat]!, turn: state.turn }),
  turn: ({ move, turn, limitMs }) => ({ key: `move-${move}`, seats: [turn], limitMs }),
  timeout: pass,
  forfeit(state, seat) {
    const seats = state.seats.filter((other) => other !== seat);
    return { ...state, seats, turn: seats[0]! };
  },
  result: ({ stones, seats, turn }) => stones === 0 || seats.length === 1 ? { winner: turn } : undefined,
};

export interface RaceTypes {
  Options: { goal: number };
  Command: { type: "speed"; speed: number };
  View: { tick: number; goal: number; seed: number; runners: Record<string, { x: number; speed?: number }> };
  Event: { type: "passed"; x: number };
  Result: { winner: Seat };
}

export const TICK = 100;

/** Runners move by their speed each tick, only you see your own speed, and the first to the goal wins. */
export const race = (extra: {
  beforeStart?: () => Promise<void>;
  onStep?: (tick: number) => void;
  /** Replaces parts of the match, to make them fail. */
  override?: Partial<TickedMatch<RaceTypes>>;
} = {}) => {
  const log = { setups: [] as Setup<RaceTypes>[], disposed: 0 };
  const game: TickedGame<RaceTypes> = {
    mode: "ticked",
    version: 1,
    seats: { min: 2, max: 3 },
    tickMs: TICK,
    parseOptions: (input) => isRecord(input) && typeof input.goal === "number" ? { goal: input.goal } : undefined,
    parseCommand: (input) => isRecord(input) && input.type === "speed" && typeof input.speed === "number"
      ? { type: "speed", speed: input.speed }
      : undefined,
    async start(setup) {
      log.setups.push(setup);
      await extra.beforeStart?.();
      // Mutated in place and returned as is, as a real simulation might.
      const runners = new Map(setup.seats.map((seat) => [seat, { x: 0, speed: 1 }]));
      let tick = 0;
      let events: { event: RaceTypes["Event"]; seats: Seat[] }[] = [];
      return {
        apply(seat, { speed }) {
          if (speed > 10) return { ok: false, reason: "too-fast" };
          runners.get(seat)!.speed = speed;
          return { ok: true };
        },
        step() {
          tick += 1;
          extra.onStep?.(tick);
          for (const [seat, runner] of runners) {
            runner.x += runner.speed;
            if (runner.x === 5) events.push({ event: { type: "passed", x: 5 }, seats: [seat] });
          }
        },
        view: (viewer) => ({
          tick,
          goal: setup.options.goal,
          seed: setup.seed,
          runners: Object.fromEntries([...runners].map(([seat, runner]) =>
            [seat, seat === viewer ? runner : { x: runner.x }])),
        }),
        drainEvents() {
          const drained = events;
          events = [];
          return drained;
        },
        forfeit: (seat) => void runners.delete(seat),
        result() {
          const [only] = runners.keys();
          if (runners.size === 1 && only !== undefined) return { winner: only };
          for (const [seat, { x }] of runners) if (x >= setup.options.goal) return { winner: seat };
          return undefined;
        },
        dispose: () => void (log.disposed += 1),
        ...extra.override,
      };
    },
  };
  return { game, log };
};
