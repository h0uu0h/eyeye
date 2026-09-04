import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@airjelly/react";
import "@airjelly/react/styles.css";
import { App } from "./App";
import "./app.css";

if (new URLSearchParams(window.location.search).get("desktop") === "1") {
  document.documentElement.dataset.runtime = "desktop";
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider placement="bottom-center">
      <App />
    </ToastProvider>
  </StrictMode>,
);
