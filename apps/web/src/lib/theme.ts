export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "whistle-theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

/**
 * Runs in <head> before the body is parsed so the first paint already uses the stored or system theme.
 * Kept in sync by hand with `resolveTheme` below; it cannot import anything.
 */
export const THEME_BOOTSTRAP = `(function(){var d=document.documentElement,t=null;try{t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})}catch(e){t=null}if(t!=="light"&&t!=="dark"){t=matchMedia(${JSON.stringify(DARK_QUERY)}).matches?"dark":"light"}d.dataset.theme=t})()`;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function storedTheme(): Theme | null {
  const value = storage()?.getItem(THEME_STORAGE_KEY);
  return value === "light" || value === "dark" ? value : null;
}

function resolveTheme(): Theme {
  return storedTheme() ?? (window.matchMedia(DARK_QUERY).matches ? "dark" : "light");
}

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

export function readTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function setTheme(theme: Theme): void {
  applyTheme(theme);
  storage()?.setItem(THEME_STORAGE_KEY, theme);
}

/** The `data-theme` attribute on <html> is the single source of truth; system and cross-tab changes are written into it. */
export function subscribeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  const media = window.matchMedia(DARK_QUERY);
  const followSystem = () => {
    if (storedTheme() === null) applyTheme(resolveTheme());
  };
  const followOtherTabs = (event: StorageEvent) => {
    if (event.key === THEME_STORAGE_KEY) applyTheme(resolveTheme());
  };
  media.addEventListener("change", followSystem);
  window.addEventListener("storage", followOtherTabs);

  return () => {
    observer.disconnect();
    media.removeEventListener("change", followSystem);
    window.removeEventListener("storage", followOtherTabs);
  };
}
