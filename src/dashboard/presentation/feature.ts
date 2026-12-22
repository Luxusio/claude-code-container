import { z } from "zod";
import { exportSettings, generalSettings, importedEntries, readSettingsFile, saveGeneral, settingsProblem, type SettingsFile } from "../../home/presentation/settings.js";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, type FeatureFactory } from "../../server/presentation/feature.js";
import { CLI_VERSION } from "../../utils.js";
import { dashboardQueries } from "../adapters/queries.js";
import { documentStore } from "../adapters/store.js";
import { createDocuments } from "../application/index.js";
import { builtinWidgets, queries, type Known, type WidgetInfo } from "../domain/index.js";

const kind = {kind:z.enum(["dashboard","layout"])};
const target = {...kind,id:z.string().min(1).max(64)};
const base = {base:z.int().nonnegative()};
/** Users write it in the code view. What is wrong with it, also its size, is told by the check of the documents. */
const doc = z.unknown();

export const createDashboardFeature: FeatureFactory = context => {
    const {services,events,projects} = context;
    const query = dashboardQueries(context);
    services.extensions?.registerBuiltin("ccc.dashboard",CLI_VERSION,{widgets:builtinWidgets.flatMap(({source,...w}) => "automation" in source ? [] : [{...w,source}])});

    function widgets(): (WidgetInfo & {extension?: string; revision?: string; available: boolean})[] {
        // Offered only if the feature behind it can answer.
        const needs: Record<string,unknown> = {"ccc.issues":services.extensions?.list("issueTrackers").length,"ccc.action":services.automations?.rules,"ccc.automationRuns":services.automations?.runs};
        const own = builtinWidgets.map(w => ({...w,available:!(w.id in needs) || Boolean(needs[w.id])}));
        const added = (services.extensions?.list("widgets") ?? []).filter(w => w.extension.id !== "ccc.dashboard" && !own.some(o => o.id === w.id))
            // A query of an extension widget belongs to that extension. It never names a request of this server.
            .map(({id,title,minimum,settings,source,extension}) => ({id,title,minimum,settings,source,extension:extension.id,revision:(extension as {revision?: string}).revision,available:true}));
        return [...own,...added];
    }
    const rules = () => services.automations?.rules?.();
    const known = (): Known => ({widgets:widgets().map(({id,minimum,settings}) => ({id,minimum,settings})),
        automations:rules()?.map(r => r.id),projects:projects.list(true).map(p => p.id)});
    const documents = createDocuments({store:documentStore(),now:Date.now,known,refuse:(code,message,details) => new ServerError(code,message,details),
        changed:(kind,id,revision) => events.publish({type:"dashboard.changed",data:{kind,id,revision}})});

    function parsed(file: unknown): SettingsFile {
        try { return readSettingsFile(file); }
        catch { throw new ServerError("invalid","CCC 설정 파일이 아니거나 값이 올바르지 않습니다. 이 버전에서 읽을 수 없는 항목이 있습니다."); }
    }
    const generalOf = ({defaultTool,inbox,usage,sessions}: SettingsFile) => ({...(defaultTool ? {defaultTool} : {}),...(inbox ? {inbox} : {}),
        ...(usage ? {usage} : {}),...(sessions ? {sessions} : {})});
    return {
        actions:{
            dashboardList:reading(z.strictObject(kind),({kind}) => documents.list(kind)),
            dashboardCheck:reading(z.strictObject({...kind,doc,imported:z.boolean().optional()}),({kind,doc,imported}) => ({problems:documents.check(kind,doc,imported)})),
            /** `base` is the revision the change started from. An older one is answered with `changed` and the difference. */
            dashboardSave:action(z.strictObject({...target,...base,doc}),({kind,id,base,doc}) => documents.save(kind,id,base,doc)),
            dashboardRemove:action(z.strictObject({...target,...base}),({kind,id,base}) => documents.remove(kind,id,base)),
            dashboardSelect:action(z.strictObject(target),({kind,id}) => documents.select(kind,id)),
            /** What a dashboard may contain on this computer. */
            dashboardCatalog:reading(z.strictObject({}),() => ({widgets:widgets(),automations:rules() ?? [],projects:projects.list().map(({id,name}) => ({id,name})),
                panels:(services.extensions?.list("panels") ?? []).filter(p => (p.extension as {revision?: string}).revision).map(({id,title}) => ({id,title}))})),
            dashboardQuery:reading(z.strictObject({query:z.enum(queries),project:z.uuid().optional(),limit:z.int().min(1).max(100).optional()}),
                async ({query:name,project,limit = 20}) => {
                    const answer = await query({query:name,project,limit});
                    return name === "usage" ? {...answer,warningPercent:generalSettings().usage.warningPercent} : answer;
                }),
            /** The user pressed an action button. The server decides what the rule may do. */
            dashboardStart:action(z.strictObject({automation:z.string().min(1).max(200),requestId:z.uuid()}),async ({automation,requestId}) => {
                if (!services.automations) throw new ServerError("unavailable","자동화 기능을 사용할 수 없습니다.");
                const rule = rules()?.find(r => r.id === automation);
                if (rules() && !rule) throw new ServerError("not-found","삭제된 자동화입니다. 위젯에서 다른 자동화를 고르세요.");
                if (rule && !rule.enabled) throw new ServerError("disabled","꺼져 있는 자동화입니다. 자동화 화면에서 켜세요.");
                return services.automations.start(automation,requestId);
            }),
            settingsRead:reading(z.strictObject({}),() => ({...generalSettings(),...settingsProblem()})),
            settingsSave:action(z.strictObject({change:z.unknown(),expected:z.unknown()}),({change,expected}) => {
                const next = parsed({...(change as object),version:2}), before = parsed({...(expected as object),version:2});
                const {defaultTool,inbox,usage,sessions} = before;
                if (!defaultTool || !inbox || !usage || next.dashboards || next.layouts) throw new ServerError("invalid","설정을 다시 읽고 시도하세요.");
                saveChecked(generalOf(next),{defaultTool,inbox,usage,...(sessions ? {sessions} : {})});
                return generalSettings();
            }),
            /** Without `only`, everything the user saved. */
            settingsExport:reading(z.strictObject({only:z.strictObject(target).optional()}),({only}) => {
                if (!only) return exportSettings(documents.saved());
                const item = documents.list(only.kind).items.find(i => i.id === only.id);
                if (!item) throw new ServerError("not-found","삭제된 화면입니다. 목록을 새로 고치세요.");
                return exportSettings([{kind:only.kind,doc:item.doc}],false);
            }),
            /** Reads the file and compares. It stores, starts and installs nothing. */
            settingsReview:reading(z.strictObject({file:z.unknown()}),({file}) => {
                const content = parsed(file);
                return {general:{current:generalSettings(),incoming:generalOf(content)},documents:documents.review(importedEntries(content))};
            }),
            settingsApply:action(z.strictObject({
                general:z.strictObject({change:z.unknown(),expected:z.unknown()}).optional(),
                documents:z.array(z.strictObject({...kind,doc,revision:z.int().nonnegative()})).max(100),
            }),({general,documents:entries}) => {
                const change = general && generalOf(parsed({...(general.change as object),version:2}));
                const expected = general && generalOf(parsed({...(general.expected as object),version:2}));
                const written = documents.accept(entries,() => {
                    if (change && expected?.defaultTool && expected.inbox && expected.usage && Object.keys(change).length) {
                        const {defaultTool,inbox,usage} = expected;
                        saveChecked(change,{...expected,defaultTool,inbox,usage});
                    }
                });
                return {written};
            }),
        },
    };
    function saveChecked(change: Parameters<typeof saveGeneral>[0], expected: Parameters<typeof saveGeneral>[1]) {
        try { saveGeneral(change,expected); }
        catch (error) {
            if ((error as Error).message === "Settings changed since preview") throw new ServerError("changed","기본 설정이 그 사이에 바뀌었습니다. 다시 확인하세요.",{current:generalSettings()});
            throw new ServerError("not-saved","기본 설정을 저장하지 못했습니다. ~/.ccc/config.json 파일을 확인하세요.");
        }
        events.publish({type:"settings.changed"});
    }
};
