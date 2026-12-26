interface Question {
  readonly title: string;
  readonly text: string;
  /** The way back, which Escape takes too. */
  readonly cancel: string;
  readonly confirm: string;
  /** `stop` when confirming loses something. */
  readonly tone: "go" | "stop";
}

/** Asks in a dialog over everything, and resolves to whether the player confirmed. */
export const ask = ({ title, text, cancel, confirm, tone }: Question) => new Promise<boolean>((resolve) => {
  const dialog = document.createElement("dialog");
  dialog.className = "question pane";
  dialog.setAttribute("aria-labelledby", "question-title");
  dialog.innerHTML = `
    <form method="dialog">
      <h2 id="question-title"></h2>
      <p></p>
      <footer><button class="btn" value=""></button><button class="btn ${tone}" value="yes" ${tone === "go" ? "autofocus" : ""}></button></footer>
    </form>`;
  dialog.querySelector("h2")!.textContent = title;
  dialog.querySelector("p")!.textContent = text;
  const [back, go] = dialog.querySelectorAll("button");
  back!.textContent = cancel;
  go!.textContent = confirm;
  dialog.addEventListener("close", () => {
    dialog.remove();
    resolve(dialog.returnValue === "yes");
  });
  document.body.append(dialog);
  dialog.showModal();
});
