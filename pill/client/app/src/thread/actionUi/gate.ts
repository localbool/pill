// Whether this screen draws native action drawers. Off in every build until the part is on the hub's own table
// (`feat:native_action_ui`, NA-1): then this is `hasFeature("native_action_ui")` and nothing else. Until then only a
// page told so before it loads draws them (the review's screenshots, `test/native-actions-shots.mjs`).

export const nativeActionsOn = (): boolean => (globalThis as { __PILL_NATIVE_ACTIONS__?: unknown }).__PILL_NATIVE_ACTIONS__ === true;
