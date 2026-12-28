import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, type FeatureFactory } from "../../server/presentation/feature.js";
import { startWork } from "../../server/presentation/start-work.js";
import { requestId } from "../adapters/platform.js";
import { startStore } from "../adapters/store.js";
import { createStarts } from "../application/index.js";
import { reviewText, type Opened, type SessionWork } from "../domain/index.js";

const connection = z.string().max(200), issueKey = z.string().min(1).max(300);

/** Lists of issues whose rows start an automation and show how its work goes. */
export const createBoardFeature: FeatureFactory = context => {
    const {services,events,report} = context, client = randomUUID();
    const automations = () => {
        const found = services.automations;
        if (!found?.look || !found.made || !found.rules) throw new ServerError("unavailable","자동화 기능을 사용할 수 없습니다.");
        return {...found,look:found.look,made:found.made,rules:found.rules};
    };
    const issues = () => { if (!services.issues) throw new ServerError("unavailable","이슈 연동을 사용할 수 없습니다."); return services.issues; };
    async function work(opened: Opened[]): Promise<SessionWork[]> {
        const found = new Map<string,SessionWork>(), key = (project: string, session: string) => project + " " + session;
        await Promise.all([...new Set(opened.map(o => o.project))].map(async project => {
            const own = opened.filter(o => o.project === project).map(o => o.session);
            try { (await services.tasks?.work(project,own))?.forEach((w,i) => found.set(key(project,own[i]),w)); } catch (error) { report(error); }
        }));
        return opened.map(o => found.get(key(o.project,o.session)) ?? {...o,asks:false,tasks:[]});
    }
    const starts = createStarts({store:startStore(),now:Date.now,request:requestId,work,
        start:(rule,request,input) => automations().start(rule,request,input),made:(rule,request) => automations().made(rule,request),run:id => automations().look(id),
        elsewhere:async items => await services.issues?.working?.(items) ?? new Map(),
        beginning:() => new ServerError("beginning","연동 화면에서 이 이슈의 세션을 여는 중입니다. 열리면 여기에도 표시됩니다.")});
    services.board = {
        working:items => starts.working(items),
        async automatic(rule,{connection,key,url},event,start) {
            let item: string;
            // The lists cannot show an issue of a connection that is gone, but the automation goes on.
            try { item = await issues().item(connection,key); } catch { return void start(); }
            if (await starts.automatic(item,rule,start,event,url ? {key,url} : undefined)) events.publish({type:"board.changed"});
        },
    };
    let stop: (() => void) | undefined;
    return {
        actions:{
            boardIssues:reading(z.strictObject({connection,query:z.string().max(5000),limit:z.int().min(1).max(100).default(20)}),async ({connection,query,limit}) => {
                const found = await issues().search(connection,query), shown = found.issues.slice(0,limit), progress = await starts.look(shown.map(i => i.item));
                return {connection:found.connection,more:!found.complete || found.issues.length > limit,issues:shown.map(({item,...i}) => ({...i,progress:progress.get(item)}))};
            }),
            /** Without asking the service, so it can follow every step of the work. */
            boardProgress:reading(z.strictObject({connection,keys:z.array(issueKey).max(100)}),async ({connection,keys}) => {
                const items = await Promise.all(keys.map(key => issues().item(connection,key))), progress = await starts.look(items);
                return {progress:Object.fromEntries(keys.flatMap((key,i) => { const found = progress.get(items[i]); return found ? [[key,found]] : []; }))};
            }),
            /** The page names the issue only. What the automation gets is read from the service. */
            boardStart:action(z.strictObject({connection,key:issueKey,automation:z.string().min(1).max(200),again:z.string().max(200).optional()}),
                async ({connection,key,automation,again}) => {
                    const rule = automations().rules().find(r => r.id === automation);
                    if (!rule) throw new ServerError("not-found","삭제된 자동화입니다. 다른 자동화를 고르세요.");
                    if (!rule.enabled) throw new ServerError("disabled","꺼져 있는 자동화입니다. 자동화 화면에서 켜세요.");
                    const {item,url,data} = await issues().get(connection,key), progress = await starts.begin(item,automation,data,again,{key,url});
                    events.publish({type:"board.changed"});
                    return {progress};
                }),
            /** What a session was opened for. Nothing if it was not started from a list. */
            boardOf:reading(z.strictObject({project:z.uuid(),session:z.string().min(1).max(200)}),at => {
                const found = starts.of(at);
                return found ? {...(found.link ? {link:found.link} : {}),auto:found.auto === true,rule:services.automations?.rules?.().find(r => r.id === found.rule)?.title} : {};
            }),
            /** What waits for the review of the user, and how far a review is that was started here. */
            boardReviews:reading(z.strictObject({}),async () => {
                const services = await issues().reviews(), progress = await starts.look(services.flatMap(s => s.reviews.map(r => r.item)));
                return {services:services.map(s => ({...s,reviews:s.reviews.map(r => ({...r,progress:progress.get(r.item)}))}))};
            }),
            boardReviewStart:action(z.strictObject({item:z.string().max(1000),again:z.string().max(200).optional()}),async ({item,again}) => {
                // Read again: the page only names it, and it may have been merged meanwhile.
                const services = await issues().reviews(), found = services.flatMap(s => s.reviews).find(r => r.item === item);
                // Whether it still waits is known only from an answer of its own service.
                const silent = found ? undefined : services.find(s => s.failed !== undefined && item.startsWith(s.from));
                if (silent) throw new ServerError("unavailable","아직 리뷰를 기다리는지 확인하지 못했습니다. 잠시 뒤 다시 시도하세요. " + silent.failed);
                if (!found) throw new ServerError("not-found","더 이상 리뷰를 기다리지 않는 변경입니다. 목록을 새로 읽으세요.");
                const {project} = found;
                if (!project) throw new ServerError("not-found","이 저장소의 폴더가 있는 프로젝트가 없습니다. 먼저 프로젝트에 연결하세요.");
                const progress = await starts.open(item,async requestId => ({project,session:(await startWork(context,{project,title:"리뷰: " + found.title.slice(0,70),text:reviewText(found),requestId,client})).session}),again,
                    {key:found.repository.split("/").at(-1) + " " + found.mark,url:found.url});
                events.publish({type:"board.changed"});
                return {progress};
            }),
        },
        start() {
            stop = events.subscribe(e => {
                if (e.type === "automation.run" && typeof e.data?.run === "string") try { starts.noted(e.data.run); } catch (error) { report(error); }
            });
        },
        stop() { stop?.(); },
    };
};
