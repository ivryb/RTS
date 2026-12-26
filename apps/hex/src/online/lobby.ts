import { joinRoom, type ClientState, type RoomClient } from "@dune77/multiplayer/client";
import { requireElement } from "../ui/shared";
import { HEX_ROOMS_PATH, HEX_VERSION, type HexTypes } from "./protocol";
import { OnlineSession } from "./session";

interface LobbyEvents {
  /** A match began, or was running already when this player came back to it. */
  play(session: OnlineSession, rival: string): void;
  /** The connection or the opponent changed. */
  changed(): void;
  /** There is something to see in the lobby: someone to wait for, or what went wrong. */
  wait(): void;
  /** The player is out of the room. */
  left(): void;
  /** `code` has changed. */
  codeChanged(): void;
}

interface Room {
  readonly code: string;
  readonly client: RoomClient<HexTypes>;
  unsubscribe: () => void;
  /** The match on screen, which stays there after its end. */
  session?: OnlineSession;
  wantsRematch: boolean;
}

type Refusal = NonNullable<ClientState<HexTypes>["error"]>;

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
/** Shared with the RTS, which is served from the same site. */
const NAME_KEY = "dune77.player-name";
const COUNTDOWN_REFRESH_MS = 250;
/** How long joining may take before the lobby says so. */
const PATIENCE_MS = 5_000;
const TITLE = document.title;

const formatClock = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

const requestRoom = async () => {
  const response = await fetch(HEX_ROOMS_PATH, { method: "POST" });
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
  const error = requireElement("#online-error");
  const picker = requireElement("#picker");
  const panel = requireElement("#room");
  const rival = requireElement("#rival");
  const status = requireElement("#room-status");
  const copyText = requireElement("#copy-invite span");
  const notice = requireElement("#notice");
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

  const isReady = () => {
    const { room: shared, seat } = room?.client.state ?? {};
    return shared?.seats.find((own) => own.seat === seat)?.ready ?? false;
  };

  const showError = (text = "", isCodeWrong = false) => {
    error.textContent = text;
    error.hidden = !text;
    codeInput.setAttribute("aria-invalid", String(isCodeWrong));
  };

  const waitingText = ({ status: connection, room: shared }: ClientState<HexTypes>) => {
    if (connection === "reconnecting") return "Connection lost. Reconnecting…";
    if (connection !== "connected" || !shared) return "Connecting…";
    const other = opponent();
    if (!other?.connected) return other ? `${other.name} is away. The match starts when they return.` : "The match starts when they join.";
    return shared.phase === "finished" ? `Waiting for ${other.name} to start a rematch.` : "Starting the match…";
  };

  const renderPanel = () => {
    picker.hidden = Boolean(room);
    panel.hidden = !room;
    if (!room) return;
    const other = opponent();
    requireElement("#own-name").textContent = ownName();
    rival.classList.toggle("is-empty", !other);
    rival.querySelector("b")!.textContent = other?.name ?? "Waiting for opponent";
    rival.querySelector(".label")!.textContent = other?.connected ? "Ready" : "Away";
    requireElement("#match-code").textContent = room.code;
    status.textContent = waitingText(room.client.state);
  };

  /** Says who is missing from a running match, and how long it will wait for them. */
  const renderNotice = () => {
    const { status: connection, room: shared } = room?.client.state ?? {};
    const other = opponent();
    const isOffline = connection === "reconnecting";
    const isMissing = Boolean(room?.session) && shared?.phase === "playing" && (isOffline || !other?.connected);
    notice.hidden = !isMissing;
    if (!isMissing) {
      clearInterval(countdown);
      countdown = undefined;
      return;
    }
    countdown ??= setInterval(renderNotice, COUNTDOWN_REFRESH_MS);
    const forfeitAt = isOffline ? undefined : other?.forfeitAt;
    requireElement("#notice-title").textContent = isOffline ? "Connection lost" : `${opponentName()} disconnected`;
    requireElement("#notice-detail").textContent = isOffline ? "Reconnecting…" : "You win if they do not return.";
    requireElement("#notice-countdown").textContent = forfeitAt === undefined ? "" : formatClock(forfeitAt - room!.client.serverNow());
  };

  const renderRematch = () => {
    const connection = room?.client.state.status;
    const other = opponent();
    // Someone whose connection only dropped comes back, and so does the button.
    rematchButton.hidden = !room || connection === "closed" || !other?.connected;
    rematchStatus.textContent = "";
    if (!room) return;
    const { wantsRematch } = room;
    rematchButton.disabled = wantsRematch;
    rematchButton.textContent = wantsRematch ? `Waiting for ${opponentName()}` : "Rematch";
    rematchStatus.textContent = connection === "closed" ? "This match has closed"
      : connection !== "connected" ? "Connection lost. Reconnecting…"
      : !other?.connected ? `${opponentName()} has left${wantsRematch ? ". The rematch starts if they return" : ""}`
      : other.ready ? `${other.name} wants a rematch` : "";
  };

  const render = () => {
    renderPanel();
    renderNotice();
    renderRematch();
    const { room: shared, seat } = room?.client.state ?? {};
    // A player who looks away while the other one moves can see in the tab when it is time.
    document.title = room?.session && shared?.turn?.seats.includes(seat!) ? `Your turn · ${TITLE}` : TITLE;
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

  /** Out of the room through no choice of the player's, which the lobby explains. */
  const drop = (text: string, isCodeWrong = false) => {
    leave();
    showError(text, isCodeWrong);
  };

  const follow = () => {
    const current = room!;
    const { client, session } = current;
    const { status: connection, room: shared, view, error: reason } = client.state;
    const isDecided = session?.getSnapshot().state.winner !== undefined;
    if (connection === "closed" && !isDecided) return drop(refusalText(reason), reason === "not-found");
    if (shared?.outcome?.type === "interrupted") {
      return drop("The server lost this match, so nobody won. Start another one.");
    }

    // Decided by the view, because a reload forgets who asked for the rematch that has now begun.
    const isRematch = isDecided && shared?.phase === "playing" && view?.state.winner === undefined;
    if (connection === "connected" && view && (isRematch || (!session && (shared?.phase === "playing" || shared?.phase === "finished")))) {
      current.session = new OnlineSession(client, view);
      // The server drops the flag with the connection, unless a reload is quicker than that.
      current.wantsRematch = isReady();
      // Listens after the session does, which then knows about its end before this shows it.
      current.unsubscribe();
      current.unsubscribe = client.subscribe(follow);
      events.play(current.session, opponentName());
    } else if ((shared?.phase === "lobby" || shared?.phase === "finished") && !isReady() && (!session || current.wantsRematch)) {
      // There is nothing to agree on first, so a match starts as soon as both players are there.
      client.setReady(true);
    }
    if (connection === "connected") codeInput.value = "";
    render();
    if (!current.session && shared && (shared.phase === "finished" || !opponent()?.connected)) events.wait();
    events.changed();
  };

  const join = (code: string) => {
    try { localStorage.setItem(NAME_KEY, nameInput.value.trim()); } catch { /* See above. */ }
    showError();
    codeInput.value = code;
    const client = joinRoom<HexTypes>({ code, name: ownName(), version: HEX_VERSION, prefix: HEX_ROOMS_PATH });
    room = { code, client, unsubscribe: client.subscribe(follow), wantsRematch: false };
    events.codeChanged();
    follow();
    // A server out of reach never answers, and the loading screen has no way back.
    setTimeout(() => {
      if (room?.client === client && !room.session && client.state.status !== "connected") events.wait();
    }, PATIENCE_MS);
  };

  const create = async () => {
    showError();
    createButton.disabled = joinButton.disabled = true;
    try {
      const code = await requestRoom();
      // The player may have started something else in the meantime.
      if (createButton.checkVisibility()) join(code);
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
  rematchButton.addEventListener("click", () => {
    room!.wantsRematch = true;
    follow();
  });

  return {
    join,
    leave,
    get code() {
      return room?.code;
    },
  };
};
