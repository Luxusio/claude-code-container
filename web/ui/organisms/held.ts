import { showTip } from "../atoms/tip";

/** Why a dialog stays open while a change is being sent. */
export const sendingNow = "처리가 끝날 때까지 닫을 수 없습니다.";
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
    box?.close();
    return true;
}
/** Closes what is open as Escape does, because the user has chosen something else outside of this page. Not while a change is being sent. */
export function leaveBoxes() {
    for (const box of [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].reverse())
        if (!held(box) && box.dispatchEvent(new Event("cancel",{cancelable:true}))) box.close();
}
