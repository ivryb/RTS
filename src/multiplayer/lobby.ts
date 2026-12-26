import { joinRoom, type ClientState, type RoomClient } from "@dune77/multiplayer/client";
import { requireElement } from "../dom";
import { formatClock, type ShownOutcome } from "../matchOutcome";
import { RemoteMatchSession } from "../matchSession";
import { DUNE77_ROOMS_PATH, DUNE77_VERSION, type Dune77Types } from "./protocol";

interface LobbyEvents {
  /** A match began, or was running already when this player came back to it. */
  play(session: RemoteMatchSession, rival: string): void;
  /** There is something to see in the lobby: who is there, or what went wrong. */
  wait(): void;
  /** The player is out of the room. */
  left(): void;
  /** `code` has changed. */
  codeChanged(): void;
}

interface Room {
  readonly code: string;
  readonly client: RoomClient<Dune77Types>;
  unsubscribe: () => void;
  /** The match on screen, which stays there after its end. */
  session?: RemoteMatchSession;
  /** The host pressed Start match, or this player Rematch. */
  wantsMatch: boolean;
}

type Refusal = NonNullable<ClientState<Dune77Types>["error"]>;

const REFUSALS: Partial<Record<Refusal, string>> = {
  "not-found": "There is no match with this code. Check it, or ask for a new link.",
  full: "This match already has two players.",
  "in-progress": "This match has already started.",
  version: "This page is older than the server. Reload it, then join again.",
  replaced: "You opened this match in another tab, so this one left it.",
  expired: "This match has closed.",
};

const refusalText = (error?: Refusal) =>
  (error && REFUSALS[error]) ?? "The server closed the connection. Try to join again.";

const DEFAULT_NAME = "Commander";
/** Shared with Hex, which is served from the same site. */
const NAME_KEY = "dune77.player-name";
const COUNTDOWN_REFRESH_MS = 250;
/** How long joining may take before the lobby says so. */
const PATIENCE_MS = 5_000;

const requestRoom = async () => {
  const response = await fetch(DUNE77_ROOMS_PATH, { method: "POST" });
  if (!response.ok) throw new Error(`The server answered ${response.status}`);
  const { code } = await response.json() as { code: string };
  return code;
};

/** The online lobby, and what the interface shows of the room while a match is played. */
export const createLobby = (events: LobbyEvents) => {
  const nameInput = requireElement<HTMLInputElement>("#player-name");
  const codeInput = requireElement<HTMLInputElement>("#code-input");
  const createButton = requireElement<HTMLButtonElement>("#create-match");
  const joinButton = requireElement<HTMLButtonElement>("#join-match");
  const startButton = requireElement<HTMLButtonElement>("#start-match");
  const error = requireElement("#online-error");
  const rival = requireElement("#rival");
  const status = requireElement("#room-status");
  const copyText = requireElement("#copy-invite span");
  const notice = requireElement("#match-notice");
  const rematchButton = requireElement<HTMLButtonElement>("#rematch");
  const rematchStatus = requireElement("#rematch-status");

  let room: Room | undefined;
  let countdown: ReturnType<typeof setInterval> | undefined;

  // The browser may refuse storage, in private windows for example; the name then lasts for the visit.
  try { nameInput.value = localStorage.getItem(NAME_KEY) ?? ""; } catch { /* See above. */ }
  const ownName = () => nameInput.value.trim() || DEFAULT_NAME;

  const opponent = () => {
    const { room: shared, seat } = room?.client.state ?? {};
    return shared?.seats.find((other) => other.seat !== seat);
  };
  const opponentName = () => opponent()?.name ?? "Your opponent";
  const isHost = ({ room: shared, seat }: ClientState<Dune77Types>) => shared !== undefined && shared.hostSeat === seat;
  const isReady = ({ room: shared, seat }: ClientState<Dune77Types>) =>
    shared?.seats.find((own) => own.seat === seat)?.ready ?? false;

  const showError = (text = "", isCodeWrong = false) => {
    error.textContent = text;
    error.hidden = !text;
    codeInput.setAttribute("aria-invalid", String(isCodeWrong));
  };

  const waitingText = (state: ClientState<Dune77Types>) => {
    if (state.status === "reconnecting") return "Connection lost. Reconnecting…";
    if (state.status !== "connected" || !state.room) return "Connecting…";
    if (state.room.phase === "starting") return "Starting the match…";
    const other = opponent();
    if (!other) return "Send the link. You start the match once they are here.";
    if (!other.connected) return `${other.name} is away. The match can start once they return.`;
    if (!isHost(state)) return `${other.name} starts the match.`;
    return room!.wantsMatch ? `Waiting for ${other.name}…` : `${other.name} is here. Start when you are.`;
  };

  const renderPanel = () => {
    requireElement("#picker").hidden = Boolean(room);
    requireElement("#room").hidden = !room;
    if (!room) return;
    const { state } = room.client;
    const other = opponent();
    requireElement("#own-name").textContent = ownName();
    rival.classList.toggle("is-empty", !other);
    requireElement("b", rival).textContent = other?.name ?? "Waiting for opponent";
    requireElement(".label", rival).textContent = !other?.connected ? "Away" : isHost(state) ? "Ready" : "Host";
    requireElement("#match-code").textContent = room.code;
    startButton.hidden = !isHost(state);
    startButton.disabled = state.status !== "connected" || state.room?.phase === "starting" || !other?.connected || room.wantsMatch;
    status.textContent = waitingText(state);
  };

  /** Says why the match stands still, and how long it will wait for the opponent. */
  const renderNotice = () => {
    const session = room?.session;
    notice.hidden = !session?.waiting;
    if (!session?.waiting) {
      clearInterval(countdown);
      countdown = undefined;
      return;
    }
    countdown ??= setInterval(renderNotice, COUNTDOWN_REFRESH_MS);
    const isOffline = session.status !== "connected";
    const forfeitAt = isOffline ? undefined : opponent()?.forfeitAt;
    requireElement("#match-notice-title").textContent = isOffline ? "Connection lost" : `${opponentName()} disconnected`;
    requireElement("#match-notice-detail").textContent = isOffline
      ? "Match paused. Reconnecting…" : "Match paused. You win if they do not return.";
    requireElement("#match-notice-countdown").textContent = forfeitAt === undefined
      ? "" : formatClock(Math.max(0, Math.ceil((forfeitAt - room!.client.serverNow()) / 1000))).replace(/^0/, "");
  };

  const renderRematch = () => {
    const connection = room?.client.state.status;
    const other = opponent();
    // Someone whose connection only dropped comes back, and so does the button.
    rematchButton.hidden = !room || connection === "closed" || !other?.connected;
    rematchStatus.textContent = "";
    // Without a rematch the way on is the menu.
    requireElement("#leave-result").classList.toggle("go", room !== undefined && rematchButton.hidden);
    if (!room) return;
    const wantsMatch = room.wantsMatch || room.client.state.room?.phase === "starting";
    rematchButton.disabled = wantsMatch;
    rematchButton.textContent = wantsMatch ? `Waiting for ${opponentName()}` : "Rematch";
    rematchStatus.textContent = connection === "closed" ? ""
      : connection !== "connected" ? "Connection lost. Reconnecting…"
      : !other?.connected ? `${opponentName()} is not here for a rematch`
      : other.ready ? `${other.name} wants a rematch` : "";
  };

  const render = () => {
    // During a match this runs on every tick.
    if (!room?.session) renderPanel();
    renderNotice();
    if (!room?.session || room.session.outcome) renderRematch();
  };

  /** Gives up the seat, and with it a match that is still on. */
  const leave = () => {
    if (!room) return;
    const left = room;
    room = undefined;
    left.unsubscribe();
    left.client.leave();
    render();
    events.codeChanged();
    events.left();
  };

  const follow = () => {
    const current = room!;
    const { client, session } = current;
    const { state } = client;
    const { status: connection, room: shared, error: reason } = state;
    if (connection === "closed" && !session) {
      leave();
      return showError(refusalText(reason), reason === "not-found");
    }
    // The press is spent, also when this start fails: another one takes another press. A player who was
    // reconnecting may see only the match itself.
    if (shared?.phase === "starting" || shared?.phase === "playing") current.wantsMatch = false;
    const isBetween = !session || session.outcome !== undefined;
    if (isBetween && connection === "connected" && shared) {
      if (shared.phase === "playing" && state.view) {
        current.session = new RemoteMatchSession(client);
        // Listens after the session does, which then knows about its end before this shows it.
        current.unsubscribe();
        current.unsubscribe = client.subscribe(follow);
        events.play(current.session, opponentName());
      } else if (shared.phase === "lobby" || shared.phase === "finished") {
        // A start was meant for the opponent who was there.
        if (!opponent()?.connected) current.wantsMatch = false;
        // The server starts a match once both are ready. A guest is, on arrival; for the host that is the
        // start button. Someone who hosts only while the other one is gone must not start it for them.
        const wantsReady = current.wantsMatch || (!session && !isHost(state));
        if (isReady(state) !== wantsReady) client.setReady(wantsReady);
      }
    }
    if (connection === "connected") codeInput.value = "";
    render();
    if (!current.session && shared) events.wait();
  };

  const join = (code: string) => {
    try { localStorage.setItem(NAME_KEY, nameInput.value.trim()); } catch { /* See above. */ }
    showError();
    codeInput.value = code;
    const client = joinRoom<Dune77Types>({ code, name: ownName(), version: DUNE77_VERSION, prefix: DUNE77_ROOMS_PATH });
    room = { code, client, unsubscribe: client.subscribe(follow), wantsMatch: false };
    events.codeChanged();
    follow();
    // A server out of reach never answers, and the loading screen has no way back.
    setTimeout(() => {
      if (room?.client === client && !room.session) events.wait();
    }, PATIENCE_MS);
  };

  const create = async () => {
    showError();
    createButton.disabled = joinButton.disabled = true;
    try {
      const code = await requestRoom();
      // The player may have started something else in the meantime.
      if (document.documentElement.dataset.screen === "menu") join(code);
    } catch (cause) {
      console.error(cause);
      showError("The server could not open a match. Check your connection, then try again.");
    } finally {
      createButton.disabled = joinButton.disabled = false;
    }
  };

  requireElement("#create-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void create();
  });
  requireElement("#join-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const code = codeInput.value.trim().toUpperCase();
    if (code) join(code);
    else codeInput.focus();
  });
  codeInput.addEventListener("input", () => showError());
  requireElement("#cancel-room").addEventListener("click", leave);
  requireElement("#copy-invite").addEventListener("click", async () => {
    const link = `${location.origin}${location.pathname}?room=${room!.code}`;
    try {
      await navigator.clipboard.writeText(link);
      copyText.textContent = "Copied";
      setTimeout(() => { copyText.textContent = "Copy link"; }, 2_000);
    } catch {
      // Without permission the player copies it by hand.
      status.textContent = link;
    }
  });
  for (const button of [startButton, rematchButton]) {
    button.addEventListener("click", () => {
      room!.wantsMatch = true;
      follow();
    });
  }

  return {
    join,
    leave,
    get code() {
      return room?.code;
    },
    /** Why the match ended, where that is not the usual reason. */
    outcomeDetail(outcome: ShownOutcome) {
      const { status: connection, error: reason } = room?.client.state ?? {};
      if (outcome === "interrupted" && connection === "closed") return refusalText(reason);
      if (!room?.session?.forfeited) return undefined;
      return outcome === "victory" ? `${opponentName()} left the match`
        : `You were away for too long, so ${opponentName()} won`;
    },
  };
};
