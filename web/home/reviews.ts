import type { Progress } from "../../src/board/domain/index.js";
import type { App, Panel } from "../app/contract";
import { createReading } from "../app/reading";
import { said, states } from "../boards/words";
import { button } from "../ui/atoms/button";
import { h } from "../ui/element";
import { row } from "../ui/molecules/layout";
import { lasting } from "./lasting";
import type { Tell } from "./order";
import { homes as shared } from "./homes";

interface Review { item: string; repository: string; mark: string; title: string; author: string; url: string; files?: number; project?: string; progress?: Progress }
interface Service { connection: string; name: string; failed?: string; reviews: Review[] }
const shown = 6;

/** Merge requests that wait for the user. A session reads one and writes down what it finds. It posts nothing. */
export function mount(root: HTMLElement, app: App, covers: (sessions: string[]) => void, tell?: Tell): Panel {
    const homes = shared(), count = h("span",{class:"home-count"}), problem = h("div"), list = h("div"), heading = h("h2",{},"리뷰 요청"), reading = createReading(app);
    let rows: Node[] = [], disposed = false;
    const drawn = lasting(list,heading,() => list.replaceChildren(...rows));
    root.replaceChildren(h("header",{},heading,count),problem,list);
    const found = reading.reader<string,Service[]>({of:() => homes.key(),place:problem,waiting:"",events:["integration.changed","board.changed"],every:300000,
        async read(_all,signal) {
            const {services} = await app.request<{services: Service[]}>("boardReviews",{},signal);
            return services.map(s => ({...s,reviews:s.reviews.filter(r => homes.shows(r.project))}));
        },
        draw(read) {
            if (disposed) return;
            const now = read ?? [], all = now.flatMap(s => s.reviews), failed = now.filter(s => s.failed), more = all.length - shown;
            covers(all.slice(0,shown).flatMap(r => r.progress?.session ? [r.progress.session.session] : []));
            root.toggleAttribute("data-none",!all.length && !failed.length);
            count.textContent = all.length ? String(all.length) : "";
            // A service that did not answer may have some, so no number is said then.
            tell?.(read && !failed.length ? {value:String(all.length),caption:"기다리는 리뷰"} : undefined);
            rows = [...all.slice(0,shown).map(line),...failed.map(s => h("p",{class:"ui-quiet"},s.name + ": " + s.failed)),
                ...(tell && !all.length && !failed.length ? [h("p",{class:"ui-quiet"},"기다리는 리뷰가 없습니다.")] : []),
                ...(more > 0 ? [h("p",{class:"ui-quiet"},`그 밖에 ${more}개`)] : [])];
            if (read || list.isConnected) drawn.late(); else drawn.now();
        }});
    function line(r: Review) {
        const {progress:p} = r, name = r.repository.split("/").at(-1) + " " + r.mark;
        const detail = [name,p ? said(p) : r.files === undefined ? r.author : `변경 파일 ${r.files}개`].filter(Boolean).join(" · ");
        const open = p && (() => p.task ? app.open("tasks",{task:p.task}) : p.session && app.select(p.session));
        const noProject = r.project ? "" : "이 저장소의 폴더가 있는 프로젝트가 없습니다. 먼저 프로젝트로 추가하세요.";
        const actions = p && !p.over ? [button("열기",open,{kind:"quiet",data:{key:"open:" + r.item}})] : p ? [button("열기",open,{kind:"quiet",data:{key:"open:" + r.item}}),button("다시 리뷰",() => start(r,name,p.session?.session),{kind:"quiet",data:{key:"review:" + r.item},blocked:noProject})]
            : [button("리뷰 시작",() => start(r,name),{data:{key:"review:" + r.item},blocked:noProject})];
        return row({title:r.title,tip:r.title,stacked:true,detail,tone:p ? states[p.state].tone : "new",data:{review:r.item,key:"item:" + r.item},href:r.url,actions});
    }
    async function start(r: Review, name: string, again?: string) {
        try {
            await app.change({about:name,done:() => "리뷰를 시작했습니다.",run:send => found.during(() => send("boardReviewStart",{item:r.item,...(again === undefined ? {} : {again})}))});
        } catch (error) { if (!disposed) app.failed(error,{check:found.refresh}); }
    }
    return reading.panel({dispose() { disposed = true; root.replaceChildren(); }});
}
