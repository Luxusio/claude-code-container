/** Automations and the connected services with their issues are still being made. The server says whether it was started with them, and
 *  without them nothing in the page leads there. The page has to know that before it draws, so it stands in the document. */
export const hasAutomation = () => typeof document === "undefined" || document.documentElement?.dataset?.automation !== "off";
