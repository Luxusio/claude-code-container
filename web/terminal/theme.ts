import type { ITheme } from "@xterm/xterm";
import { token } from "../app/theme";
import "../ui/tokens/work-tokens.css";

/** xterm draws with colors, not with variables of the page. */
export const terminalTheme = (): ITheme => ({background:token("--terminal"),foreground:token("--terminal-text"),cursor:token("--terminal-cursor"),
    cursorAccent:token("--terminal"),selectionBackground:token("--terminal-selection")});
