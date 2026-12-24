import { expect, it } from "vitest";
import { shortAgo } from "../../web/sessions/parts/state.js";

it("tells in a few letters how long ago something was", () => {
    const minute = 60_000, now = 100 * 24 * 60 * minute, ago = (minutes: number) => shortAgo(now - minutes * minute,now);
    expect([ago(-3),ago(0),ago(1),ago(59),ago(60),ago(24 * 60 - 1),ago(24 * 60),ago(9 * 24 * 60)]).toEqual(["방금","방금","1분","59분","1시간","23시간","1일","9일"]);
});
