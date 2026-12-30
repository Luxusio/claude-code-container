import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { AppletDraft } from "../../web/applet/model.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function setupDom() {
    standInPage();
    const body = inPage(document.body);
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    return {body};
}

describe("Pass 11 Wave C regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("home #2: applet/make.ts strips stale action when clearing custom button label on retry", async () => {
        setupDom();
        const {setPage} = await import("../../web/app/page.js");
        setPage({store:{options:() => ({defaultTool:"claude",missing:[]})}} as never);

        let saveHandler: ((draft: AppletDraft) => Promise<unknown>) | undefined;
        vi.doMock("../../web/applet/edit",() => ({
            editApplet:async (_app: App, _first: AppletDraft, opts: {save: (draft: AppletDraft) => Promise<unknown>}) => {
                saveHandler = opts.save;
                return true;
            },
        }));
        let saveCalls = 0;
        vi.doMock("../../web/home/homes",() => ({
            homes:() => ({
                settings:() => ({}),
                save:async () => {
                    if (++saveCalls === 1) throw new Error("place-failed");
                },
            }),
        }));

        try {
            const {knownApplet} = await import("../../web/applet/model.js");
            const {addFromSkill} = await import("../../web/applet/make.js");
            const app: App = {
                request:vi.fn(),
                change:vi.fn(async ({run}) => ({value:await run(async (action: string, params?: {draft?: AppletDraft; revision?: number}) => {
                    if (action === "appletCreate") return {id:"app-1",rule:"r-1",revision:1,enabled:true,...params?.draft};
                    if (action === "appletSave") {
                        // Matches backend src/applet/application/applets.ts:78 (omits deleted `action`)
                        const out = {...params?.draft,id:"app-1",rule:"r-1",revision:(params?.revision ?? 1) + 1,enabled:true};
                        return out;
                    }
                    return {};
                }),told:false})) as App["change"],
                onEvents:() => () => undefined,
                say:vi.fn(),
                failed:vi.fn(),
                confirm:vi.fn(async () => true),
                select:vi.fn(),
                open:vi.fn(),
            };

            await addFromSkill(app,{plugin:"pl",skill:"sk",command:"요약",hint:"",description:"",callable:true},"p1");
            expect(saveHandler).toBeDefined();

            const firstDraft: AppletDraft = {
                name:"요약",icon:"spark",action:"보내기",project:"p1",runtime:"claude",
                work:{skill:{plugin:"pl",skill:"sk"}},inputs:[],
            };
            // 1) First attempt creates applet with action="보내기", then place() fails leaving editApplet open!
            await expect(saveHandler!(firstDraft)).rejects.toThrow("place-failed");
            expect(knownApplet("app-1")?.action).toBe("보내기");

            // 2) User clears custom action (edit.ts deletes `draft.action`) and retries!
            const secondDraft: AppletDraft = {
                name:"요약",icon:"spark",project:"p1",runtime:"claude",
                work:{skill:{plugin:"pl",skill:"sk"}},inputs:[],
            };
            await saveHandler!(secondDraft);
            // Stale `action: "보내기"` MUST be stripped from `made` and `rememberApplet(made)`!
            expect(knownApplet("app-1")?.action).toBeUndefined();
        } finally {
            vi.doUnmock("../../web/applet/edit");
            vi.doUnmock("../../web/home/homes");
        }
    });

    it("tasks #2: .task-line .ui-row-main:focus-visible uses inset -2px outline so overflow:hidden never clips keyboard focus", async () => {
        const {readFileSync} = await import("node:fs");
        const {join} = await import("node:path");
        const css = readFileSync(join(import.meta.dirname,"../../web/tasks/line.css"),"utf8");
        expect(css).toContain(".task-line .ui-row-main:focus-visible{outline-offset:-2px}");
    });
});
