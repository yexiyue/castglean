// Never mount the workspace router, telemetry or global shortcuts in the
// recorder. A browser may visit the same path to see the unavailable state.
if (location.pathname === "/listen") {
  void import("./components/voices/listen/entry");
} else {
  void import("./main");
}
