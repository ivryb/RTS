import type { PublicSeat } from "@dune77/multiplayer";
import { joinRoom, type ClientState, type RoomClient } from "@dune77/multiplayer/client";
import { hudIcon } from "../hudIcons";
import { formatClock, type ShownOutcome } from "../matchOutcome";
import { RemoteMatchSession } from "../matchSession";
import { DUNE77_ROOMS_PATH, DUNE77_VERSION, type Dune77Types } from "./protocol";

interface MultiplayerEvents {
  /** `code` has changed: the player entered a room, or the room turned them away. */
  roomChanged(): void;
  /** A match in the room began, or was running already when this player came back to it. */
  play(session: RemoteMatchSession): void;
  /** The player went back to the skirmish. */
  exit(): void;
}

type Refusal = NonNullable<ClientState<Dune77Types>["error"]>;

const REFUSALS: Partial<Record<Refusal, string>> = {
  "not-found": "There is no room with this code. Rooms close ten minutes after everyone has left.",
  full: "This room already has two players.",
  "in-progress": "This room's match has already started.",
  version: "This page is older than the server. Reload it, then join again.",
  replaced: "You opened this room in another tab, so this one left it.",
  expired: "This room has closed.",
};

const refusalText = (error?: Refusal) =>
  (error && REFUSALS[error]) ?? "The server closed the connection. Try to join again.";

const DEFAULT_NAME = "Commander";
const NAME_KEY = "dune77.player-name";
const COUNTDOWN_REFRESH_MS = 250;

const element = <Type extends HTMLElement>(id: string) => document.querySelector<Type>(`#${id}`)!;

const requestRoom = async () => {
  const response = await fetch(new URL(DUNE77_ROOMS_PATH, location.origin), { method: "POST" });
  if (!response.ok) throw new Error(`The server answered ${response.status}`);
  const { code } = await response.json() as { code: string };
  return code;
};

/** The multiplayer lobby, and what the HUD shows of the room while a match is played. */
export const createMultiplayer = (events: MultiplayerEvents) => {
  const dialog = element<HTMLDialogElement>("multiplayer");
  const form = element<HTMLFormElement>("join-room");
  const nameInput = element<HTMLInputElement>("player-name");
  const codeInput = element<HTMLInputElement>("room-code-input");
  const createButton = element<HTMLButtonElement>("create-room");
  const joinButton = element<HTMLButtonElement>("join-button");
  const error = element("multiplayer-error");
  const lobby = element("room");
  const inviteLink = element<HTMLInputElement>("invite-link");
  const copyButton = element<HTMLButtonElement>("copy-invite");
  const readyButton = element<HTMLButtonElement>("toggle-ready");
  const notice = element("match-notice");
  const rematchButton = element<HTMLButtonElement>("rematch");
  const surrenderButton = element<HTMLButtonElement>("surrender-match");
  const surrenderConfirm = element<HTMLDialogElement>("surrender-confirm");

  let room: { code: string; client: RoomClient<Dune77Types>; unsubscribe: () => void } | undefined;
  /** The match on screen. It stays after its end until the player asks for a rematch or leaves. */
  let match: RemoteMatchSession | undefined;
  let countdown: ReturnType<typeof setInterval> | undefined;

  // The browser may refuse storage, in private windows for example; the name then lasts for the visit.
  try { nameInput.value = localStorage.getItem(NAME_KEY) ?? ""; } catch { /* See above. */ }

  const opponent = () => {
    const { room: shared, seat } = room?.client.state ?? {};
    return shared?.seats.find((other) => other.seat !== seat);
  };

  const showError = (text = "") => {
    error.textContent = text;
    error.hidden = !text;
  };

  /** Someone who followed a link has one thing to do, unless the room turns out to be gone. */
  const showInvited = (invited: boolean) => {
    for (const id of ["create-room", "join-divider"]) element(id).hidden = invited;
    joinButton.className = invited ? "primary" : "quiet";
  };

  const renderSeat = (seat: PublicSeat | undefined) => {
    const row = document.createElement("li");
    if (!seat) {
      row.className = "is-empty";
      row.textContent = "Waiting for an opponent";
      return row;
    }
    const isYou = seat.seat === room?.client.state.seat;
    row.classList.toggle("is-you", isYou);
    row.append(
      Object.assign(document.createElement("strong"), { textContent: seat.name }),
      Object.assign(document.createElement("small"), {
        textContent: `${isYou ? "You" : "Opponent"} · ${seat.connected ? "Connected" : "Disconnected"}`,
      }),
      Object.assign(document.createElement("b"), {
        textContent: seat.ready ? "Ready" : "Not ready", className: seat.ready ? "is-ready" : "",
      }),
    );
    return row;
  };

  const lobbyStatus = ({ status, room: shared }: ClientState<Dune77Types>) => {
    if (status === "reconnecting") return "Connection lost. Reconnecting…";
    if (status !== "connected" || !shared) return "Connecting to the room…";
    if (shared.phase === "starting") return "Starting the match…";
    const other = opponent();
    if (!other?.connected) return "Send the link to your opponent. The match starts when you are both ready.";
    if (!isReady()) return other.ready ? `${other.name} is ready. Press Ready to start.` : "The match starts when you are both ready.";
    return `Waiting for ${other.name} to be ready.`;
  };

  const isReady = () => {
    const { room: shared, seat } = room?.client.state ?? {};
    return shared?.seats.find((own) => own.seat === seat)?.ready ?? false;
  };

  const renderLobby = () => {
    form.hidden = Boolean(room);
    lobby.hidden = !room;
    if (!room) return;
    const { state } = room.client;
    const waitingForOpponent = !opponent()?.connected;
    element("room-code").textContent = room.code;
    inviteLink.value = `${location.origin}${location.pathname}?room=${room.code}`;
    element("seats").replaceChildren(...[0, 1].map((number) =>
      renderSeat(state.room?.seats.find(({ seat }) => seat === number))));
    element("room-status").textContent = lobbyStatus(state);
    copyButton.className = waitingForOpponent ? "primary" : "quiet";
    readyButton.textContent = isReady() ? "Cancel ready" : "Ready";
    readyButton.className = isReady() || waitingForOpponent ? "quiet" : "primary";
    readyButton.disabled = state.status !== "connected" || !state.room || state.room.phase === "starting";
  };

  /** Says why the match stands still, and how long it will wait for the opponent. */
  const renderNotice = () => {
    const waiting = match?.waiting ?? false;
    notice.hidden = !waiting;
    if (!waiting) {
      clearInterval(countdown);
      countdown = undefined;
      return;
    }
    countdown ??= setInterval(renderNotice, COUNTDOWN_REFRESH_MS);
    const away = opponent();
    const offline = match!.status !== "connected";
    const { forfeitAt } = offline ? {} : away ?? {};
    element("match-notice-title").textContent = offline ? "Connection lost" : `${away?.name ?? "Your opponent"} disconnected`;
    element("match-notice-detail").textContent = offline
      ? "Reconnecting. Your opponent wins if you are away for too long."
      : "The match is paused. You win if they do not return in time.";
    element("match-notice-countdown").textContent = forfeitAt === undefined
      ? "" : formatClock(Math.max(0, Math.ceil((forfeitAt - room!.client.serverNow()) / 1000)));
  };

  const renderRematch = () => {
    const status = element("rematch-status");
    const closed = room?.client.state.status === "closed";
    const other = opponent();
    const available = !closed && Boolean(other?.connected);
    rematchButton.hidden = closed;
    rematchButton.className = available ? "" : "quiet";
    element("leave-room").className = available ? "quiet" : "";
    status.textContent = closed || !other ? ""
      : !other.connected ? `${other.name} has left the room.`
      : other.ready ? `${other.name} wants a rematch.` : "";
    status.classList.toggle("is-invite", available);
    status.hidden = !status.textContent;
  };

  const render = () => {
    // During a match this runs on every tick, and then the lobby is closed.
    if (!match) renderLobby();
    renderNotice();
    surrenderButton.disabled = Boolean(match?.outcome);
    if (match?.outcome) renderRematch();
  };

  const follow = () => {
    const { state } = room!.client;
    if (!match && state.status === "closed") {
      room = undefined;
      showInvited(false);
      showError(refusalText(state.error));
      events.roomChanged();
    } else if (!match && state.room?.phase === "playing" && state.view) {
      match = new RemoteMatchSession(room!.client);
      // Listens after the match does, which then knows about its end before this shows it.
      room!.unsubscribe();
      room!.unsubscribe = room!.client.subscribe(follow);
      dialog.close();
      events.play(match);
    }
    if (match?.outcome) surrenderConfirm.close();
    render();
  };

  const join = (code: string) => {
    const name = nameInput.value.trim() || DEFAULT_NAME;
    try { localStorage.setItem(NAME_KEY, name); } catch { /* See above. */ }
    showError();
    const client = joinRoom<Dune77Types>({ code, name, version: DUNE77_VERSION, prefix: DUNE77_ROOMS_PATH });
    room = { code, client, unsubscribe: client.subscribe(follow) };
    events.roomChanged();
    follow();
  };

  const create = async () => {
    showError();
    createButton.disabled = joinButton.disabled = true;
    try {
      const code = await requestRoom();
      if (dialog.open) join(code);
    } catch (cause) {
      console.error(cause);
      showError("The server could not open a room. Check your connection, then try again.");
    } finally {
      createButton.disabled = joinButton.disabled = false;
    }
  };

  /** Opens the lobby. A player who has a name already goes straight into the invited room. */
  const open = (invitation?: string) => {
    showError();
    codeInput.value = invitation ?? "";
    showInvited(Boolean(invitation));
    render();
    dialog.showModal();
    if (invitation && nameInput.value) join(invitation);
    else nameInput.focus();
  };

  /** Back to the skirmish, from the lobby or from a match, which the opponent wins if it is still on. */
  const leaveRoom = () => {
    room?.unsubscribe();
    room?.client.leave();
    room = match = undefined;
    render();
    events.exit();
  };

  element("open-multiplayer").prepend(hudIcon("multiplayer"));
  surrenderButton.prepend(hudIcon("surrender"));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const code = codeInput.value.trim().toUpperCase();
    if (code) join(code);
    else codeInput.focus();
  });
  createButton.addEventListener("click", create);
  for (const id of ["close-multiplayer", "leave-lobby"]) element(id).addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => {
    // Escape is too easy to press for giving up a room.
    if (room) event.preventDefault();
  });
  dialog.addEventListener("keydown", (event) => {
    // Chromium allows a second Escape past `cancel`, so block it on keydown while in a room.
    if (event.key === "Escape" && room) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    // It also closes when a match begins.
    if (!match) leaveRoom();
  });
  readyButton.addEventListener("click", () => room?.client.setReady(!isReady()));
  copyButton.addEventListener("click", async () => {
    inviteLink.select();
    try {
      await navigator.clipboard.writeText(inviteLink.value);
      copyButton.textContent = "Copied";
      setTimeout(() => { copyButton.textContent = "Copy link"; }, 2_000);
    } catch {
      // Without permission the link stays selected, ready to copy by hand.
    }
  });
  rematchButton.addEventListener("click", () => {
    match = undefined;
    room!.client.setReady(true);
    render();
    dialog.showModal();
  });
  element("leave-room").addEventListener("click", leaveRoom);
  surrenderButton.addEventListener("click", () => surrenderConfirm.showModal());
  element("keep-fighting").addEventListener("click", () => surrenderConfirm.close());
  element("confirm-surrender").addEventListener("click", () => {
    surrenderConfirm.close();
    leaveRoom();
  });

  return {
    open,
    /** The lobby covers the screen, so what is behind it stands still. */
    get isOpen() {
      return dialog.open;
    },
    get code() {
      return room?.code;
    },
    /** Why the match ended, where that is not the usual reason. */
    outcomeDetail(outcome: ShownOutcome) {
      const { status, error: reason } = room?.client.state ?? {};
      if (outcome === "interrupted" && status === "closed") return refusalText(reason);
      if (!match?.forfeited) return undefined;
      return outcome === "victory" ? "Your opponent left the match."
        : "You were disconnected for too long, so your opponent won.";
    },
  };
};
