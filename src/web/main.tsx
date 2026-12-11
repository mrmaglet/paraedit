import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { CHECK_PATH, CheckPage, EDITOR_WINDOW } from "./CheckPage.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { getLocale } from "./i18n.ts";
import "./styles.css";

document.documentElement.lang = getLocale();

// The syntax check is a page of its own (/check); everything else is the editor.
const isCheck = location.pathname.replace(/\/+$/, "") === CHECK_PATH;
// The check opens keys in the editor's tab, which it finds by this name.
if (!isCheck && !window.name) window.name = EDITOR_WINDOW;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      {isCheck ? <CheckPage /> : <App />}
    </ErrorBoundary>
  </StrictMode>,
);
