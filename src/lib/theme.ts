/**
 * Dark, Light, or whichever the phone is in: chosen in You, kept on this
 * device, and dark until something is chosen. `styles.css` reads the result
 * from `data-theme` on the document.
 */
export type ThemeMode = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

const STORAGE_KEY = "trackit:theme";
const listeners = new Set<() => void>();
let currentMode: ThemeMode = loadStoredMode();
let mqBound = false;

function loadStoredMode(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "dark" || raw === "light" || raw === "system") return raw;
  } catch {
    // Ignore restricted storage environments.
  }
  return "dark";
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "dark" || mode === "light") return mode;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "dark";
  }
}

export function getThemeMode(): ThemeMode {
  return currentMode;
}

export function applyTheme(mode: ThemeMode = currentMode): ResolvedTheme {
  currentMode = mode;
  const resolved = resolveTheme(mode);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.dataset.theme = resolved;
    root.style.colorScheme = resolved;
    const meta = document.querySelector('meta[name="theme-color"]');
    const color = resolved === "dark" ? "#1b2022" : "#e6e9e8";
    if (meta) {
      meta.setAttribute("content", color);
    } else {
      const m = document.createElement("meta");
      m.name = "theme-color";
      m.content = color;
      document.head.appendChild(m);
    }
  }
  if (!mqBound && typeof window !== "undefined" && typeof window.matchMedia === "function") {
    mqBound = true;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (currentMode === "system") {
        applyTheme("system");
        listeners.forEach((fn) => fn());
      }
    };
    mq.addEventListener?.("change", onChange);
  }
  return resolved;
}

export function setThemeMode(mode: ThemeMode): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors.
  }
  applyTheme(mode);
  listeners.forEach((fn) => fn());
}

export function subscribeTheme(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
