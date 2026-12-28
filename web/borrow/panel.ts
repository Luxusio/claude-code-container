import type { Browser } from "../../src/borrow/domain/index.js";
import { RequestError, type PanelModule } from "../app/contract";
import { explain, register } from "../app/errors";
import { failure } from "../app/failure";
import { createReading } from "../app/reading";
import { button, details, empty, field, form, h, input, row } from "../ui";
import "./panel.css";

interface Shown extends Browser { holder?: {project: string; session: string; waits?: true}; signingIn?: true }
register("borrow",{
    "in-use":"지금 AI가 쓰고 있습니다. 먼저 돌려받으세요.",
    "browser-missing":"이 컴퓨터에서 크롬이나 엣지를 찾지 못했습니다. 크롬을 설치한 뒤 다시 누르세요.",
    "no-display":"이 컴퓨터에는 창을 띄울 화면이 없습니다. 화면이 있는 컴퓨터의 CCC에서 추가하세요.",
    "window-open":"브라우저 창이 아직 열려 있습니다. 그 창을 직접 닫은 뒤 다시 누르세요.",
});

/** Browsers in which the user signs in once, and which agents then borrow. */
export const mount: PanelModule["mount"] = (root,app) => {
    const problem = h("div",{class:"ui-stack"}), list = h("div",{class:"ui-stack"});
    const add = button("추가",() => ask(),{icon:"plus",data:{key:"borrow-add"}});
    root.append(h("p",{class:"ui-quiet"},"로그인이 필요한 사이트를 AI가 테스트할 때 빌려주는 브라우저입니다. 평소 쓰는 브라우저와는 별개입니다."),problem,list);
    const reading = createReading(app), browsers = reading.reader({of:() => "all",place:problem,waiting:"불러오는 중",events:["borrow.changed"],
        read:(_all,signal) => app.request<{browsers: Shown[]}>("borrowList",{},signal),draw(value) {
            list.replaceChildren(...(!value ? [] : value.browsers.length ? [...value.browsers.map(entry),h("div",{},add)]
                : [empty("사이트에 한 번 로그인해 두면, AI가 허락을 받고 빌려 씁니다.",{title:"아직 브라우저가 없습니다",action:{label:"브라우저 추가",main:true,run:ask}})]));
        }});
    const change = (about: string, action: string, params: object, done = () => undefined as string | undefined) =>
        browsers.during(() => app.change({about,done,run:send => send(action,params)}));

    async function ask() {
        const address = input({label:"테스트할 사이트 주소",placeholder:"예: example.com"});
        await form({title:"브라우저 추가",about:"borrow",action:"로그인 창 열기",failed:error => failure(app,error),
            body:[field("테스트할 사이트 주소",address).root,h("p",{class:"ui-quiet"},"새 창이 열리면 사이트에 로그인하세요. 다 되면 여기로 돌아와 ‘로그인 마침’을 누르거나 창을 닫으면 됩니다.")],
            submit:() => change("브라우저 추가","borrowAdd",{address:address.value})});
    }
    function agreed({id,agreed}: Shown) {
        const projects = [...new Set(agreed.map(a => a.project))];
        return !!projects.length && details("묻지 않고 빌려주는 프로젝트 " + projects.length + "개",projects.map(project => row({title:projectName(project),detail:agreed.filter(a => a.project === project).map(a => new URL(a.site).host).join(", "),
            actions:[button("다시 묻기",() => change("다시 묻기","borrowForget",{browser:id,project}).then(() => undefined,app.failed),{kind:"quiet"})]})));
    }
    const names = new Map<string,string>(), projectName = (id: string) => names.get(id) ?? "프로젝트";
    void app.request("projectList").then(({projects}) => { for (const {id,name} of projects) names.set(id,name); }).catch(() => undefined);
    function entry(shown: Shown) {
        const {id,name,holder,signingIn} = shown, run = (about: string, action: string, params = {}) => change(about,action,{browser:id,...params}).then(() => undefined,app.failed);
        const session = holder && (app.sessionName?.(holder.project,holder.session) ?? "세션");
        const state = holder ? {tone:holder.waits ? "wait" as const : "good" as const,state:holder.waits ? "허락 기다림" : "빌려줌",detail:"‘" + session + "’ 세션" + (holder.waits ? "이 허락을 기다립니다" : "에서 쓰는 중")} : signingIn ? {tone:"wait" as const,state:"로그인 중",detail:"열린 창에서 로그인하세요"} : {detail:"빌려줄 수 있음"};
        return h("div",{class:"ui-stack"},row({title:name,...state,data:{browser:id},stacked:true,actions:[
            holder && button("세션 보기",() => { app.select({project:holder.project,session:holder.session}); },{kind:"quiet"}),
            holder && button("돌려받기",() => run("돌려받기","borrowTakeBack"),{data:{key:"borrow-back-" + id}}),
            !holder && signingIn && button("로그인 마침",() => run("로그인 마침","borrowFinish"),{kind:"main",data:{key:"borrow-finish-" + id}}),
            !holder && !signingIn && button("다시 로그인",() => run("다시 로그인","borrowSignIn"),{data:{key:"borrow-in-" + id}}),
            !holder && button("삭제",async () => {
                if (await app.confirm({title:name + " 브라우저를 삭제할까요?",text:"이 브라우저에 저장된 로그인이 이 컴퓨터에서 지워집니다. 사이트의 계정은 그대로입니다.",action:"삭제",danger:true})) await run("삭제","borrowRemove");
            },{kind:"quiet",data:{key:"borrow-remove-" + id}})]}),agreed(shown));
    }
    return reading.panel({});
};
