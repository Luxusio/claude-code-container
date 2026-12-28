/** The first session on an iOS device builds WebDriverAgent, which takes minutes. */
export const IOS_APPIUM_SESSION_TIMEOUT_MS = 240_000;
/** The start of the Appium server before that. */
const IOS_APPIUM_START_TIMEOUT_MS = 60_000;
const BACKENDS: readonly unknown[] = ["ios-simulator", "ios-device"];

/**
 * What a tool may need before its own work, on top of its usual time. Everybody who waits for the tool has to allow it, or the
 * preparation is cut off and starts again with the next call. Without a backend the device may be an iOS one.
 */
export function iosSessionPreparationMs(tool: string, backend: unknown): number {
    const opensSession = tool.startsWith("mobile_") || tool === "device_screenshot";
    return opensSession && (backend === undefined || backend === null || BACKENDS.includes(backend))
        ? IOS_APPIUM_START_TIMEOUT_MS + IOS_APPIUM_SESSION_TIMEOUT_MS : 0;
}

const SESSION_TOOLS: ReadonlySet<string> = new Set([
    "mobile_dump_ui", "mobile_wait_for_text", "mobile_tap", "mobile_double_tap", "mobile_long_press", "mobile_swipe", "mobile_drag",
    "mobile_type_text", "mobile_key", "mobile_home", "mobile_lock", "mobile_unlock", "mobile_rotate_left", "mobile_rotate_right", "mobile_set_orientation",
]);
/** A simulator does these with simctl. */
const PHONE_SESSION_TOOLS: ReadonlySet<string> = new Set(["device_screenshot", "mobile_screenshot", "mobile_wait_for_app", "mobile_stop_app"]);

/** Whether the tool cannot work without Appium. The time above is a generous limit, and says nothing about that. */
export function opensIosSession(tool: string, backend: unknown): boolean {
    return BACKENDS.includes(backend) && (SESSION_TOOLS.has(tool) || backend === "ios-device" && PHONE_SESSION_TOOLS.has(tool));
}
