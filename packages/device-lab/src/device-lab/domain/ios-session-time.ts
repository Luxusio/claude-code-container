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
