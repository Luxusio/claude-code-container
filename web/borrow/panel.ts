import type { Browser } from "../../src/borrow/domain/index.js";
import type { PanelModule } from "../app/contract";
import { failure } from "../app/failure";
import { createReading } from "../app/reading";
import { button, details, empty, field, form, h, input, row, section } from "../ui";
import { texts } from "./words";

/** `missing`: what the user has to do before there is one. */
interface Androids { missing?: "android-missing" | "android-image-missing"; running: {project: string; session: string; waits?: true}[] }
interface Shown extends Browser { holder?: {project: string; session: string; waits?: true}; signingIn?: true }

/** Browsers in which the user signs in once and which agents then borrow, and the Androids that agents have now. */
export const mount: PanelModule["mount"] = (root,app) => {
    const problem = h("div",{class:"ui-stack"}), list = h("div",{class:"ui-stack"});
    const add = button("추가",() => ask(),{icon:"plus",data:{key:"borrow-add"}});
    const androids = h("div",{class:"ui-stack"});
    root.append(problem,section("내 브라우저",[list],{hint:"로그인이 필요한 사이트를 AI가 테스트할 때 빌려줍니다. 평소 쓰는 브라우저와는 별개입니다."}),
        section("가상 안드로이드",[androids],{hint:"AI가 앱을 테스트할 때 새로 켜고, 끝나면 버립니다. 내 계정은 들어 있지 않습니다."}));
    const reading = createReading(app), browsers = reading.reader({of:() => "all",place:problem,waiting:"불러오는 중",events:["borrow.changed"],
        read:(_all,signal) => app.request<{browsers: Shown[]; android: Androids}>("borrowList",{},signal),draw(value) {
            androids.replaceChildren(...(value ? phones(value.android) : []));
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
        return !!projects.length && details("묻지 않고 빌려주는 프로젝트 " + projects.length + "개",projects.map(project => row({title:projectName(project),detail:[...new Set(agreed.filter(a => a.project === project).map(a => new URL(a.address).host))].join(", "),
            actions:[button("다시 묻기",() => change("다시 묻기","borrowForget",{browser:id,project}).then(() => undefined,app.failed),{kind:"quiet"})]})));
    }
    const names = new Map<string,string>(), projectName = (id: string) => names.get(id) ?? "프로젝트";
    void app.request("projectList").then(({projects}) => { for (const {id,name} of projects) names.set(id,name); }).catch(() => undefined);
    const sessionOf = ({project,session}: {project: string; session: string}) => "‘" + (app.sessionName?.(project,session) ?? "세션") + "’ 세션";
    const visit = ({project,session}: {project: string; session: string}) => button("세션 보기",() => { app.select({project,session}); },{kind:"quiet"});
    function phones({missing,running}: Androids) {
        if (missing) return [row({title:missing === "android-missing" ? "안드로이드 스튜디오 받기" : "가상 기기가 필요합니다",detail:texts[missing],stacked:true,...(missing === "android-missing" ? {href:"https://developer.android.com/studio"} : {})})];
        if (!running.length) return [h("p",{class:"ui-quiet"},"지금 켜져 있는 것이 없습니다.")];
        return running.map(own => row({title:sessionOf(own),tone:own.waits ? "wait" : "good",state:own.waits ? "켜는 중" : "켜짐",detail:own.waits ? "켜는 중" : "쓰는 중",data:{android:own.session},stacked:true,
            actions:[visit(own),button("끄기",() => change("가상 안드로이드 끄기","borrowTurnOff",{session:own.session}).then(() => undefined,app.failed),{data:{key:"borrow-off-" + own.session}})]}));
    }
    function entry(shown: Shown) {
        const {id,name,holder,signingIn} = shown, run = (about: string, action: string, params = {}) => change(about,action,{browser:id,...params}).then(() => undefined,app.failed);
        const state = holder ? {tone:holder.waits ? "wait" as const : "good" as const,state:holder.waits ? "허락 기다림" : "빌려줌",detail:sessionOf(holder) + (holder.waits ? "이 허락을 기다립니다" : "에서 쓰는 중")} : signingIn ? {tone:"wait" as const,state:"로그인 중",detail:"열린 창에서 로그인하세요"} : {detail:"빌려줄 수 있음"};
        return h("div",{class:"ui-stack"},row({title:name,...state,data:{browser:id},stacked:true,actions:[
            holder && visit(holder),
            holder && button("돌려받기",() => run("돌려받기","borrowTakeBack"),{data:{key:"borrow-back-" + id}}),
            !holder && signingIn && button("로그인 마침",() => run("로그인 마침","borrowFinish"),{kind:"main",data:{key:"borrow-finish-" + id}}),
            !holder && !signingIn && button("다시 로그인",() => run("다시 로그인","borrowSignIn"),{data:{key:"borrow-in-" + id}}),
            !holder && button("삭제",async () => {
                if (await app.confirm({title:name + " 브라우저를 삭제할까요?",text:"이 브라우저에 저장된 로그인이 이 컴퓨터에서 지워집니다. 사이트의 계정은 그대로입니다.",action:"삭제",danger:true})) await run("삭제","borrowRemove");
            },{kind:"quiet",data:{key:"borrow-remove-" + id}})]}),agreed(shown));
    }
    return reading.panel({});
};
