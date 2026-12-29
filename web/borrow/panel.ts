import type { Browser, Phone } from "../../src/borrow/domain/index.js";
import { testPlace } from "../../src/borrow/domain/index.js";
import type { PanelModule } from "../app/contract";
import { failure } from "../app/failure";
import { rename } from "../app/rename";
import { createReading } from "../app/reading";
import { button, details, empty, field, form, h, input, row, section } from "../ui";
import { texts } from "./words";
import "./parts/card.css";

/** `missing`: what the user has to do before there is one. */
interface Fresh { missing?: "android-missing" | "android-image-missing" | "windows-missing"; running: {project: string; session: string; waits?: true}[] }
interface Holder { project: string; session: string; has?: true; waits?: true }
interface Shown extends Browser { holder?: Holder; signingIn?: true }
type Handy = Omit<Phone,"serial"> & {holder?: Holder}

/** Browsers in which the user signs in once and phones, which agents then borrow, and the new Androids and Windows that agents have now. */
export const mount: PanelModule["mount"] = (root,app) => {
    const problem = h("div",{class:"ui-stack"}), list = h("div",{class:"ui-stack"});
    const add = button("추가",() => ask(),{icon:"plus",data:{key:"borrow-add"}});
    const androids = h("div",{class:"ui-stack"}), windows = h("div",{class:"ui-stack"}), mine = h("div",{class:"ui-stack"}), addPhone = button("추가",() => askPhone(),{icon:"plus",data:{key:"borrow-add-phone"}});
    const windowsPart = section("가상 윈도우",[windows],{hint:"AI가 프로그램을 테스트할 때 새로 켜고, 끝나면 모두 지웁니다. 이 컴퓨터의 파일과 계정은 들어 있지 않습니다."});
    windowsPart.hidden = true;
    root.append(problem,section("내 브라우저",[list],{hint:"로그인이 필요한 사이트를 AI가 테스트할 때 빌려줍니다. 평소 쓰는 브라우저와는 별개입니다."}),
        section("내 휴대폰",[mine],{hint:"AI가 만든 앱을 진짜 휴대폰에서 테스트할 때 빌려줍니다. 안드로이드만 됩니다."}),
        section("가상 안드로이드",[androids],{hint:"AI가 앱을 테스트할 때 새로 켜고, 끝나면 모두 지웁니다. 내 계정은 들어 있지 않습니다."}),windowsPart);
    const reading = createReading(app), browsers = reading.reader({of:() => "all",place:problem,waiting:"불러오는 중",events:["borrow.changed"],
        read:(_all,signal) => app.request<{browsers: Shown[]; phones: Handy[]; android: Fresh; windows?: Fresh}>("borrowList",{},signal),draw(value) {
            mine.replaceChildren(...(!value ? [] : value.phones.length ? [...value.phones.map(handy),h("div",{},addPhone)]
                : [empty("케이블로 한 번 연결해 두면, AI가 허락을 받고 빌려 씁니다.",{title:"아직 휴대폰이 없습니다",action:{label:"휴대폰 추가",run:askPhone}})]));
            androids.replaceChildren(...(value ? fresh(value.android,"가상 안드로이드") : []));
            windowsPart.hidden = !value?.windows;
            windows.replaceChildren(...(value?.windows ? fresh(value.windows,"가상 윈도우") : []));
            list.replaceChildren(...(!value ? [] : value.browsers.length ? [...value.browsers.map(entry),h("div",{},add)]
                : [empty("사이트에 한 번 로그인해 두면, AI가 허락을 받고 빌려 씁니다.",{title:"아직 브라우저가 없습니다",action:{label:"브라우저 추가",main:true,run:ask}})]));
        }});
    const change = (about: string, action: string, params: object, done = () => undefined as string | undefined) =>
        browsers.during(() => app.change({about,done,run:send => send(action,params)}));

    async function ask() {
        const address = input({label:"테스트할 사이트 주소",placeholder:"예: example.com"});
        await form({title:"브라우저 추가",about:"borrow",action:"로그인 창 열기",failed:error => failure(app,error),
            body:[field("테스트할 사이트 주소",address).root,h("p",{class:"ui-quiet"},"새 창이 열리면 사이트에 로그인하세요. 다 되면 여기로 돌아와 ‘로그인 마침’을 누르거나 창을 닫으면 됩니다. 로그인이 됐는지는 CCC가 알 수 없습니다. 다 못 했으면 나중에 ‘다시 로그인’을 누르세요.")],
            submit:() => change("브라우저 추가","borrowAdd",{address:address.value})});
    }
    async function askPhone() {
        await form({title:"휴대폰 추가",about:"borrow",action:"추가",failed:error => failure(app,error),
            body:[h("ol",{class:"borrow-steps"},h("li",{},"휴대폰 설정의 ‘휴대전화 정보’에서 ‘빌드번호’를 일곱 번 누르면 ‘개발자 옵션’이 생깁니다. 거기서 ‘USB 디버깅’을 켭니다."),h("li",{},"휴대폰을 이 컴퓨터에 케이블로 연결합니다."),h("li",{},"‘추가’를 누르고, 휴대폰에 뜨는 창에서 ‘허용’을 누릅니다."))],
            submit:() => change("휴대폰 추가","borrowAddPhone",{})});
    }
    /** `of`: what a kept yes is about, in the words of the user. */
    function agreed(agreed: Browser["agreed"], of: (address: string) => string, forget: (one: Browser["agreed"][number]) => Promise<unknown>) {
        return !!agreed.length && details("묻지 않고 빌려주는 곳 " + agreed.length + "개",agreed.map(one => row({title:of(one.address),detail:projectName(one.project) + " 프로젝트",
            actions:[button("허락 취소",() => forget(one).then(() => undefined,app.failed),{kind:"quiet"})]})));
    }
    const names = new Map<string,string>(), projectName = (id: string) => names.get(id) ?? "프로젝트";
    void app.request("projectList").then(({projects}) => { for (const {id,name} of projects) names.set(id,name); }).catch(() => undefined);
    const sessionOf = ({project,session}: {project: string; session: string}) => "‘" + (app.sessionName?.(project,session) ?? "세션") + "’ 세션";
    const visit = ({project,session}: {project: string; session: string}) => button("세션 보기",() => { app.select({project,session}); },{kind:"quiet"});
    function fresh({missing,running}: Fresh, name: string) {
        if (missing) return [empty(texts[missing],missing === "android-missing" ? {title:"안드로이드 스튜디오가 필요합니다",action:{label:"안드로이드 스튜디오 받기",run:() => { window.open("https://developer.android.com/studio","_blank","noopener"); }}} : {title:missing === "windows-missing" ? "윈도우 샌드박스가 필요합니다" : "가상 기기가 필요합니다"})];
        if (!running.length) return [h("p",{class:"ui-quiet"},"지금 켜져 있는 " + name + "가 없습니다.")];
        return running.map(own => row({title:sessionOf(own),tone:own.waits ? "wait" : "good",state:own.waits ? "켜는 중" : "켜짐",detail:own.waits ? "켜는 중" : "쓰는 중",data:{fresh:own.session},stacked:true,
            actions:[visit(own),button("끄기",() => change(name + " 끄기","borrowTurnOff",{session:own.session}).then(() => undefined,app.failed),{data:{key:"borrow-off-" + own.session}})]}));
    }
    const lent = (holder: Holder) => ({tone:holder.waits ? "wait" as const : "good" as const,state:holder.waits ? "허락 기다림" : "빌려줌",detail:sessionOf(holder) + (holder.waits ? "이 허락을 기다립니다" : "에서 쓰는 중")});
    function handy({id,name,holder,agreed:kept}: Handy) {
        const run = (about: string, action: string, params = {}) => change(about,action,{phone:id,...params}).then(() => undefined,app.failed);
        return h("div",{class:"ui-stack"},row({title:name,...(holder ? lent(holder) : {detail:"빌려줄 수 있음"}),data:{phone:id},stacked:true,actions:[
            holder && visit(holder),
            holder && button("돌려받기",() => run("돌려받기","borrowTakeBackPhone"),{data:{key:"borrow-back-" + id}}),
            !holder && button("삭제",async () => {
                if (await app.confirm({title:name + " 휴대폰을 목록에서 뺄까요?",text:"AI가 설치한 앱은 휴대폰에 남습니다. 필요 없으면 휴대폰에서 지우세요.",action:"삭제",danger:true})) await run("삭제","borrowRemovePhone");
            },{kind:"quiet",data:{key:"borrow-remove-" + id}})]}),agreed(kept,app => app === testPlace ? "AI가 만든 앱" : app,one => run("허락 취소","borrowForgetPhone",one)));
    }
    function entry(shown: Shown) {
        const {id,name,holder,signingIn} = shown, run = (about: string, action: string, params = {}) => change(about,action,{browser:id,...params}).then(() => undefined,app.failed);
        const state = holder ? lent(holder) : signingIn ? {tone:"wait" as const,state:"로그인 중",detail:"열린 창에서 로그인하세요"} : {detail:(name === new URL(shown.address).host ? "" : new URL(shown.address).host + " · ") + "빌려줄 수 있음"};
        return h("div",{class:"ui-stack"},row({title:name,...state,data:{browser:id},stacked:true,actions:[
            holder && visit(holder),
            holder && button("돌려받기",() => run("돌려받기","borrowTakeBack"),{data:{key:"borrow-back-" + id}}),
            !holder && signingIn && button("로그인 마침",() => run("로그인 마침","borrowFinish"),{kind:"main",data:{key:"borrow-finish-" + id}}),
            !holder && !signingIn && button("다시 로그인",() => run("다시 로그인","borrowSignIn"),{data:{key:"borrow-in-" + id}}),
            !holder && button("이름 바꾸기",event => void rename(app,{title:"브라우저 이름 바꾸기",about:id,name,back:event.currentTarget as HTMLElement,submit:async name => { await change("이름 바꾸기","borrowRename",{browser:id,name}); }}),{kind:"quiet",data:{key:"borrow-name-" + id}}),
            !holder && button("삭제",async () => {
                if (await app.confirm({title:name + " 브라우저를 삭제할까요?",text:"이 브라우저에 저장된 로그인이 이 컴퓨터에서 지워집니다. 사이트의 계정은 그대로입니다.",action:"삭제",danger:true})) await run("삭제","borrowRemove");
            },{kind:"quiet",data:{key:"borrow-remove-" + id}})]}),agreed(shown.agreed,address => address,one => run("허락 취소","borrowForget",{...one})));
    }
    return reading.panel({});
};
