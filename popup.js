import { initQuickPanel } from "./controls.js";

document.getElementById("openOptionsBtn").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

initQuickPanel().catch((err) => {
  console.error("Tabsift: failed to load popup", err);
});
