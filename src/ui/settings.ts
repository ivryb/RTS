import { icon } from "@dune77/game-ui/icons";
import { sound } from "../audio";
import { SCROLL_MODES, type MapCamera } from "../camera";
import { requireElement } from "../dom";

// The browser may refuse storage, in private windows for example; the choice then lasts for the visit.
const recall = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const remember = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* See above. */ } };

const SCROLL_MODE_KEY = "dune77.scroll-mode";
const SCROLL_SPEED_KEY = "dune77.scroll-speed";

const setLevel = (slider: HTMLInputElement) => {
  const { min, max, valueAsNumber } = slider;
  slider.style.setProperty("--level", `${(valueAsNumber - +min) / (+max - +min) * 100}%`);
};

/** Connects the controls on the Settings page, and every mute button. */
export const bindSettings = (camera: MapCamera) => {
  const scrollMode = requireElement("#scroll-mode");
  const scrollSpeed = requireElement<HTMLInputElement>("#scroll-speed");
  const volume = requireElement<HTMLInputElement>("#sound-volume");
  const muteButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-mute]")];

  camera.scrollMode = SCROLL_MODES.find((mode) => mode === recall(SCROLL_MODE_KEY)) ?? "auto";
  requireElement<HTMLInputElement>(`[value="${camera.scrollMode}"]`, scrollMode).checked = true;
  scrollMode.addEventListener("change", () => {
    const chosen = requireElement<HTMLInputElement>(":checked", scrollMode).value;
    camera.scrollMode = SCROLL_MODES.find((mode) => mode === chosen)!;
    remember(SCROLL_MODE_KEY, chosen);
  });

  const applyScrollSpeed = () => {
    camera.scrollSpeed = scrollSpeed.valueAsNumber;
    setLevel(scrollSpeed);
    requireElement<HTMLOutputElement>("#scroll-speed-level").value = `${scrollSpeed.value}%`;
  };
  // The slider holds the default, and keeps whatever was stored within its range.
  scrollSpeed.value = recall(SCROLL_SPEED_KEY) ?? scrollSpeed.defaultValue;
  applyScrollSpeed();
  scrollSpeed.addEventListener("input", () => {
    applyScrollSpeed();
    remember(SCROLL_SPEED_KEY, scrollSpeed.value);
  });

  const showSound = () => {
    const percent = Math.round(sound.volume * 100);
    volume.value = String(percent);
    setLevel(volume);
    requireElement<HTMLOutputElement>("#sound-level").value = sound.muted ? "Muted" : `${percent}%`;
    for (const button of muteButtons) {
      button.innerHTML = icon(sound.muted ? "muted" : "sound");
      button.title = sound.muted ? "Unmute · N" : "Mute · N";
      button.setAttribute("aria-label", "Mute");
      button.setAttribute("aria-pressed", String(sound.muted));
    }
  };
  const toggleMute = () => {
    sound.muted = !sound.muted;
    showSound();
    sound.play("select");
  };
  for (const button of muteButtons) button.addEventListener("click", toggleMute);
  volume.addEventListener("input", () => {
    sound.volume = volume.valueAsNumber / 100;
    sound.muted = false;
    showSound();
    sound.play("select");
  });
  showSound();

  return { toggleMute };
};
