import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withParticle } from "../../web/app/particle.js";
import { changeSetting } from "../../web/app/setting.js";
import { meansFiles } from "../../web/app/pasted.js";
import { toward } from "../../web/git/words.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => { standInPage(); });
afterEach(() => { vi.unstubAllGlobals(); });

it("takes the particle that fits the last sound, also of a number", () => {
    expect(["서버","파일","1.0","1.2","2.0.1","1.5","v1-beta",""].map(word => withParticle(word,"을","를"))).toEqual(
        ["서버를","파일을","1.0을","1.2를","2.0.1을","1.5를","v1-beta을(를)","을(를)"]);
    expect(withParticle("파일","이","가","‘파일’")).toBe("‘파일’이");
});
it("takes 로 behind a vowel and ㄹ, and 으로 behind the others", () => {
    expect(["버그","파일","수정","v1","v3","main","20%"].map(toward)).toEqual(["버그로","파일로","수정으로","v1로","v3으로","main(으)로","20%로"]);
    expect(["파일","버그","수정","1","7","8","10","v1","main","20%"].map(w => withParticle(w,"으로","로"))).toEqual(["파일로","버그로","수정으로","1로","7로","8로","10으로","v1로","main(으)로","20%로"]);
    expect(meansFiles("C:\\Users\\me\\shot.png",[{name:"shot.png"}])).toBe(true);
});
it("formats setting saved notices with Korean particles instead of (으)로", async () => {
    const dones: string[] = [];
    const base = {version:1 as const,defaultTool:"claude",inbox:{showRead:false,refreshSeconds:10},usage:{warningPercent:20},sessions:{nameFromPrompt:true}};
    const app = {change:async ({done,run}: {done(v: unknown): unknown; run(send: (a: string) => Promise<unknown>): Promise<unknown>}) => {
        const value = await run(async () => base);
        dones.push(String(done(value)));
        return {value,told:true};
    }};
    await changeSetting(app as never,"names",true);
    await changeSetting(app as never,"showRead",true);
    await changeSetting(app as never,"seconds",10);
    await changeSetting(app as never,"warning",20);
    await changeSetting(app as never,"tool","claude");
    expect(dones).toEqual(["켬으로 저장했습니다.","표시로 저장했습니다.","10초로 저장했습니다.","20%로 저장했습니다.","Claude(으)로 저장했습니다."]);
});
it("says which version of a plugin goes on", async () => {
    const {review} = await import("../../web/plugins/review.js");
    const version = {revision:"a",version:"1.2",skills:[],servers:[],views:[],provides:[],automations:[],permissions:[],domains:[],needs:[]};
    const plugin = {name:"p",state:"running",active:"a",versions:[version],waiting:{...version,revision:"b",version:"1.3",from:"1.2",base:"a"}};
    const shown = review(plugin as never,false,{projects:"all",approve() {},decline() {}}) as HTMLElement;
    expect(shown.textContent).toContain("확인할 때까지 지금 버전(1.2)을 계속 사용합니다.");
});
it("counts the issues that an automatic start would take", async () => {
    const {issuesView} = await import("../../web/integrations/issues.js");
    let complete = true;
    const confirm = vi.fn(async () => false), carryOut = vi.fn();
    const act = (work: () => Promise<unknown>) => work();
    // The list below the form is not what counts here.
    const request = vi.fn(async () => ({issues:[{},{}],complete})).mockResolvedValueOnce({issues:[],complete});
    const host = {request,confirm,carryOut,act,alive:() => true,projects:() => [],reload:async () => undefined};
    const view = issuesView(host as never);
    view.update({connections:[{id:"c",kind:"jira-cloud",name:"Jira",tracks:true,token:true}],kinds:[],limit:2,records:[],
        mapping:{solutions:[],environment:"local"},watches:[{id:"w",connection:"c",query:"q",everySeconds:300,enabled:true,autoStart:true}]} as never);
    const save = () => (view.element as unknown as {all: {tag: string; textContent: string; press(): void}[]}).all.find(e => e.tag === "button" && e.textContent.includes("저장"))!.press();
    save();
    await vi.waitFor(() => expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({text:expect.stringContaining("이슈는 2개입니다.")})));
    complete = false;
    save();
    await vi.waitFor(() => expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({text:expect.stringContaining("이슈는 2개 이상입니다.")})));
    expect(carryOut).not.toHaveBeenCalled();
});
it("asks about the version of a plugin that is saved to a file", async () => {
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",class {});
    vi.stubGlobal("CSS",{escape:(text: string) => text});
    const {mount} = await import("../../web/plugins/panel.js");
    const version = {revision:"a",version:"1.2",at:1,ran:true,skills:[],servers:[],views:[],provides:[],automations:[],permissions:[],domains:[],needs:[]};
    const plugin = {id:"p",name:"도구",description:"",state:"running",active:"a",versions:[version],projects:"all",source:{type:"file",name:"p"},settings:[],contributions:[],output:"",inUse:0,omitted:[],doubtful:[]};
    const answers = {pluginList:{plugins:[plugin],shipped:[],builtin:[],projects:[]},pluginFiles:{files:[]}};
    const app = {request:async (action: keyof typeof answers) => answers[action],onEvents:() => () => undefined,failed:(error: unknown) => { throw error; }};
    // What the stand-in lacks and the list of the cards needs.
    const create = document.createElement.bind(document);
    Object.assign(document,{createElement:(tag: string) => {
        const made = create(tag) as HTMLElement & {children: unknown[]};
        Object.defineProperty(made,"childNodes",{get:() => made.children});
        return made;
    }});
    const root = inPage(document.createElement("div")), panel = mount(root as unknown as HTMLElement,app as never,{});
    panel.setVisible(true);
    const save = await vi.waitFor(() => { const found = root.all.find(e => e.tag === "button" && e.textContent === "파일로 저장"); expect(found).toBeDefined(); return found!; },{timeout:3000});
    save.press();
    await vi.waitFor(() => expect(inPage(document.body).textContent).toContain("파일로 저장: 도구 1.2"),{timeout:3000});
});
