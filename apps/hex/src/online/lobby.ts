import { joinRoom, type ClientState, type RoomClient } from "@dune77/multiplayer/client";
import { requireElement } from "../ui/hud";
import { HEX_ROOMS_PATH, HEX_VERSION, type HexTypes } from "./protocol";
import { OnlineSession } from "./session";

interface LobbyEvents {
  /** A match began, or was running already when this player came back to it. */
  play(session: OnlineSession): void;
  /** The connection or the opponent changed. */
  changed(): void;
  /** `code` has changed: the player entered a room or is out of it. */
  roomChanged(): void;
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
  const dialog = requireElement<HTMLDialogElement>("#online");
  const form = requireElement<HTMLFormElement>("#join-form");
  const nameInput = requireElement<HTMLInputElement>("#player-name");
  const codeInput = requireElement<HTMLInputElement>("#code-input");
  const createButton = requireElement<HTMLButtonElement>("#create-match");
  const joinButton = requireElement<HTMLButtonElement>("#join-match");
  const error = requireElement("#online-error");
  const waiting = requireElement("#waiting-room");
  const inviteLink = requireElement<HTMLInputElement>("#invite-link");
  const copyButton = requireElement<HTMLButtonElement>("#copy-invite");
  const notice = requireElement("#notice");
  const rematchButton = requireElement<HTMLButtonElement>("#rematch");
  const leaveConfirm = requireElement<HTMLDialogElement>("#leave-confirm");

  let room: Room | undefined;
  let countdown: ReturnType<typeof setInterval> | undefined;

  // The browser may refuse storage, in private windows for example; the name then lasts for the visit.
  try { nameInput.value = localStorage.getItem(NAME_KEY) ?? ""; } catch { /* See above. */ }

  const opponent = () => {
    const { room: shared, seat } = room?.client.state ?? {};
    return shared?.seats.find((other) => other.seat !== seat);
  };

  const isReady = () => {
    const { room: shared, seat } = room?.client.state ?? {};
    return shared?.seats.find((own) => own.seat === seat)?.ready ?? false;
  };

  const showError = (text = "") => {
    error.textContent = text;
    error.hidden = !text;
  };

  /** Someone who followed a link has one thing to do, unless the match turns out to be gone. */
  const showInvited = (invited: boolean) => {
    for (const selector of ["#create-match", "#join-divider"]) requireElement(selector).hidden = invited;
    joinButton.classList.toggle("is-primary", invited);
    requireElement("#online-intro").textContent = invited ? "You are invited to a match, one against one."
      : "One against one. Create a match and send your opponent the link, or join theirs.";
  };

  const waitingText = ({ status, room: shared }: ClientState<HexTypes>) => {
    if (status === "reconnecting") return "Connection lost. Reconnecting…";
    if (status !== "connected" || !shared) return "Connecting…";
    const other = opponent();
    if (!other?.connected) return "Waiting for your opponent. The match starts when they join.";
    return shared.phase === "finished" ? `Waiting for ${other.name} to start a rematch.` : "Starting the match…";
  };

  const renderDialog = () => {
    form.hidden = Boolean(room);
    waiting.hidden = !room;
    if (!room) return;
    requireElement("#match-code").textContent = room.code;
    inviteLink.value = `${location.origin}${location.pathname}?room=${room.code}`;
    requireElement("#waiting-status").textContent = waitingText(room.client.state);
  };

  /** Says who is missing from a running match, and how long it will wait for them. */
  const renderNotice = () => {
    const { status, room: shared } = room?.client.state ?? {};
    const other = opponent();
    const isOffline = status === "reconnecting";
    const isMissing = Boolean(room?.session) && shared?.phase === "playing" && (isOffline || !other?.connected);
    notice.hidden = !isMissing;
    if (!isMissing) {
      clearInterval(countdown);
      countdown = undefined;
      return;
    }
    countdown ??= setInterval(renderNotice, COUNTDOWN_REFRESH_MS);
    const forfeitAt = isOffline ? undefined : other?.forfeitAt;
    requireElement("#notice-title").textContent = isOffline ? "Connection lost" : `${other?.name ?? "Your opponent"} disconnected`;
    requireElement("#notice-detail").textContent = isOffline ? "Reconnecting…" : "You win if they do not return in time.";
    requireElement("#notice-countdown").textContent = forfeitAt === undefined ? "" : formatClock(forfeitAt - room!.client.serverNow());
  };

  const renderRematch = () => {
    const { status } = room!.client.state;
    const other = opponent();
    const isClosed = status === "closed";
    // Someone whose connection only dropped comes back, and so does the button.
    rematchButton.hidden = isClosed || !other?.connected;
    rematchButton.disabled = room!.wantsRematch;
    requireElement("#rematch-status").textContent = isClosed ? "This match has closed."
      : status !== "connected" ? "Connection lost. Reconnecting…"
      : !other?.connected ? `${other?.name ?? "Your opponent"} has left.${room!.wantsRematch ? " The rematch starts if they return." : ""}`
      : other.ready ? `${other.name} wants a rematch.`
      : room!.wantsRematch ? `Waiting for ${other.name} to agree.` : "";
  };

  const render = () => {
    renderDialog();
    renderNotice();
    const { room: shared, seat } = room?.client.state ?? {};
    // A player who looks away while the other one moves can see in the tab when it is time.
    document.title = room?.session && shared?.turn?.seats.includes(seat!) ? `Your turn · ${TITLE}` : TITLE;
    if (!room) return;
    requireElement("#opponent-name").textContent = opponent()?.name ?? "";
    renderRematch();
  };

  /** Gives up the seat, and with it a match that is still on. */
  const leave = () => {
    const left = room;
    room = undefined;
    left?.unsubscribe();
    left?.client.leave();
    leaveConfirm.close();
    render();
    events.roomChanged();
  };

  /** Out of the room through no choice of the player's, which the lobby explains. */
  const drop = (text: string) => {
    leave();
    showInvited(false);
    showError(text);
    if (!dialog.open) dialog.showModal();
  };

  const follow = () => {
    const current = room!;
    const { client, session } = current;
    const { status, room: shared, view, error: reason } = client.state;
    const isDecided = session?.getSnapshot().state.winner !== undefined;
    if (status === "closed" && !isDecided) return drop(refusalText(reason));
    if (shared?.outcome?.type === "interrupted") {
      return drop("The server lost this match, so nobody won. Start another one.");
    }

    // Decided by the view, because a reload forgets who asked for the rematch that has now begun.
    const isRematch = isDecided && shared?.phase === "playing" && view?.state.winner === undefined;
    if (status === "connected" && view && (isRematch || (!session && (shared?.phase === "playing" || shared?.phase === "finished")))) {
      current.session = new OnlineSession(client, view);
      // The server drops the flag with the connection, unless a reload is quicker than that.
      current.wantsRematch = isReady();
      // Listens after the session does, which then knows about its end before this shows it.
      current.unsubscribe();
      current.unsubscribe = client.subscribe(follow);
      dialog.close();
      events.play(current.session);
    } else if ((shared?.phase === "lobby" || shared?.phase === "finished") && !isReady() && (!session || current.wantsRematch)) {
      // There is nothing to agree on first, so a match starts as soon as both players are there.
      client.setReady(true);
    }
    render();
    events.changed();
  };

  const join = (code: string) => {
    const name = nameInput.value.trim() || DEFAULT_NAME;
    try { localStorage.setItem(NAME_KEY, name); } catch { /* See above. */ }
    showError();
    const client = joinRoom<HexTypes>({ code, name, version: HEX_VERSION, prefix: HEX_ROOMS_PATH });
    room = { code, client, unsubscribe: client.subscribe(follow), wantsRematch: false };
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
      showError("The server could not open a match. Check your connection, then try again.");
    } finally {
      createButton.disabled = joinButton.disabled = false;
    }
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const code = codeInput.value.trim().toUpperCase();
    if (code) join(code);
    else codeInput.focus();
  });
  createButton.addEventListener("click", create);
  requireElement("#close-online").addEventListener("click", () => dialog.close());
  requireElement("#leave-waiting").addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => {
    // Escape is too easy to press for giving up a room.
    if (room) event.preventDefault();
  });
  dialog.addEventListener("keydown", (event) => {
    // Chromium lets a second Escape past `cancel`.
    if (event.key === "Escape" && room) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    // It also closes when a match begins.
    if (!room?.session) leave();
  });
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
    room!.wantsRematch = true;
    follow();
  });
  requireElement("#leave-room").addEventListener("click", leave);
  requireElement("#leave-match").addEventListener("click", () => leaveConfirm.showModal());
  requireElement("#keep-playing").addEventListener("click", () => leaveConfirm.close());
  requireElement("#confirm-leave").addEventListener("click", leave);

  return {
    /** A player who has a name already goes straight into the match they are invited to. */
    open(invitation?: string) {
      showError();
      codeInput.value = invitation ?? "";
      showInvited(Boolean(invitation));
      render();
      dialog.showModal();
      if (invitation && nameInput.value) join(invitation);
    },
    get code() {
      return room?.code;
    },
  };
};
