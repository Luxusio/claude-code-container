import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Request, Row, Status } from "../git/domain/model.js";
import { CommitBox } from "../../web/git/commit.js";
import type { Git } from "../../web/git/git.js";
import type { SheetOptions } from "../../web/git/sheet.js";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => { standInPage(); vi.stubGlobal("HTMLElement",StandInElement); });
afterEach(() => { vi.unstubAllGlobals(); });

const row = (layer: "unstaged" | "staged") => ({id:layer + " a",path:"a.md",code:"M",layer,seen:"1"}) as unknown as Row;
const status = (index: string, layer: "unstaged" | "staged") => ({index,head:"h",branch:"main",changes:[row(layer)]}) as unknown as Status;
/** The user presses the button that saves everything. `stages`: what happens while the files are being staged. */
async function saves(stages: (folder: {visible: boolean}) => boolean) {
    let isHere = true;
    const ran: Request[] = [], asked: SheetOptions[] = [], undone: string[] = [];
    const folder = {visible:true,checkout:"c",scope:{project:"p"},status:status("before","unstaged"),poll:async () => undefined,
        hold:<T>(work: () => Promise<T>) => work(),now:async () => status("after","staged")};
    const git = {folder,full:false,choices:{now:() => () => isHere,change:() => undefined},message:{say:() => undefined},failed:(error: unknown) => { throw error; },
        runAll:async (steps: {request: Request}[]) => { ran.push(...steps.map(s => s.request)); isHere = stages(folder); return true; },
        ask:async (options: SheetOptions) => { asked.push(options); },undone:(what: string) => { undone.push(what); }} as unknown as Git;
    await (new CommitBox(git) as unknown as {save(): Promise<void>}).save();
    return {ran:ran.map(r => r.kind),asked,undone};
}

it("saves what was staged for it also if the panel is hidden meanwhile, and reads nothing for itself any more", async () => {
    const {ran,asked:[options]} = await saves(folder => { folder.visible = false; return true; });
    expect(ran).toEqual(["stage"]);
    expect(options.shown).toMatchObject({ids:{index:"after"},files:[{layer:"staged"}]});
});

it("says that nothing was saved if the panel was closed meanwhile", async () => {
    expect(await saves(() => false)).toMatchObject({asked:[],undone:["변경 저장"]});
});
