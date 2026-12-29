import { showTip } from "../atoms/tip";

/** Why a dialog stays open while a change is being sent. */
export const sendingNow = "처리가 끝날 때까지 닫을 수 없습니다.";
/** What a dialog is closed with that was left for something behind it. */
export const leftFor = "elsewhere";
/** While a change is being sent. */
export const held = (box: Element) => box.getAttribute("closedby") === "none";
/** Closes the dialog around `pressed`, for an action that leads to something behind it. While a change is being sent it stays
 *  open like for Escape, says why, and the answer is false. True also without a dialog. */
export function leaveDialog(pressed: Element): boolean {
    const box = pressed.closest("dialog");
    if (box && held(box)) {
        showTip(pressed,sendingNow);
        return false;
    }
    // The user goes elsewhere and has not given up what they typed.
    box?.close(leftFor);
    return true;
}
