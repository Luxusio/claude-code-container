export const DEVICE_SCREENSHOT_LIMIT_BYTES = 32 * 1024 * 1024;

/** The answer of a tool with the largest screenshot in it: Base64 makes four characters of three bytes. */
export const DEVICE_SCREENSHOT_ANSWER_LIMIT_BYTES = Math.ceil(DEVICE_SCREENSHOT_LIMIT_BYTES / 3) * 4 + 64 * 1024;
