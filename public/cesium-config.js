window.CESIUM_BASE_URL = "/cesium/";
window.__CLIENT_ERRORS__ = [];
window.addEventListener("error", (event) => {
  window.__CLIENT_ERRORS__.push({
    type: "error",
    message: event.message,
    source: event.filename,
    line: event.lineno,
    column: event.colno
  });
});
window.addEventListener("unhandledrejection", (event) => {
  window.__CLIENT_ERRORS__.push({
    type: "rejection",
    message: event.reason?.message || String(event.reason)
  });
});
