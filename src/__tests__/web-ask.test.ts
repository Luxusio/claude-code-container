import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Ask } from "../agent/application/asks.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

beforeEach(() => { standInPage(); });
afterEach(() => { vi.unstubAllGlobals(); });

it("says on the card of a permission when it does not show everything, and offers the terminal", async () => {
    const {askCard} = await import("../../web/talk/ask.js"), terminal = vi.fn(), ask: Ask = {id:"a",tool:"Bash",about:{command:"echo a"}};
    const card = (more: Partial<Ask>) => inPage(askCard({...ask,...more},{terminal,decide:() => Promise.resolve(true)}));
    expect(card({}).textContent).not.toContain("전부가 아닙니다");
    const cut = card({cut:true}); expect(cut.textContent).toContain("전부가 아닙니다");
    cut.all.find(e => e.tag === "button" && e.textContent === "터미널에서 답하기")!.press(); expect(terminal).toHaveBeenCalledTimes(1);
});
