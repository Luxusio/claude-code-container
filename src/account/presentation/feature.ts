import { z } from "zod";
import { action, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { createAccounts } from "../application/index.js";
import { nativeAccountPorts, stillSignedIn } from "../composition/native.js";
import type { Change, Runtime } from "../domain/index.js";
import type { AccountPorts } from "../ports/index.js";

const profile = typed(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),"소문자, 숫자, 점, 하이픈, 밑줄로 64자까지 쓸 수 있습니다."),
    runtime = z.enum(["claude","codex","antigravity"]);
const alias = typed(z.string().trim().min(1).max(60),"별명은 1자부터 60자까지 쓸 수 있습니다."), account = z.uuid();
const change: z.ZodType<Change> = z.discriminatedUnion("kind",[
    z.strictObject({kind:z.literal("connect"),profile,runtime,source:profile,alias}),
    z.strictObject({kind:z.literal("disconnect"),profile,account}),
    z.strictObject({kind:z.literal("order"),profile,accounts:z.array(account).max(100)}),
    z.strictObject({kind:z.literal("rename"),account,alias}),
    z.strictObject({kind:z.literal("separate"),profile,separate:z.boolean()}),
    z.strictObject({kind:z.literal("create"),profile}),
]);
/** Names of the usage rows that the page already knows. */
const providers = {claude:"claude",codex:"codex",antigravity:"agy"};
const isRuntime = (value: string): value is Runtime => runtime.safeParse(value).success;

/** `ports` is replaced only by tests with stand-in logins. */
export const accountFeature = (ports?: (changed: () => void) => AccountPorts): FeatureFactory => context => {
    const accounts = createAccounts((ports ?? nativeAccountPorts)(() => context.events.publish({type:"account.changed"})));
    context.services.accounts = {
        profiles:() => accounts.profiles().map(name => ({id:name,name})),
        accountOf(session) {
            const found = accounts.binding(session);
            if (!found || (found.usable === "cli" && !stillSignedIn(found.runtime,found.profile,found.identity))) return undefined;
            return {account:found.account,label:found.label,runtime:found.runtime};
        },
        conversation(session,id,place) { accounts.conversation(session,id,place && isRuntime(place.runtime) ? {...place,runtime:place.runtime} : undefined); },
        checkComputer(resumeOf,kind) { if (isRuntime(kind)) accounts.checkComputer(resumeOf,kind); },
        freshen:name => accounts.freshen(name),
        conversationsOf:sessions => accounts.conversationsOf(sessions),
        async capacity(name,kind) {
            // A shell needs no account.
            return isRuntime(kind) ? accounts.capacity(name,kind) : {available:true};
        },
        assign:request => accounts.assign(request),
        async usageOf(id) {
            const found = await accounts.usageById(id);
            return found && {state:found.state,windows:found.windows};
        },
        usage:async () => (await accounts.usageRows()).map(({runtime,...row}) => ({provider:providers[runtime],...row})),
    };
    let stop: (() => void) | undefined;
    return {async start() {
        stop = context.events.subscribe(({type,session,data}) => { if (type === "session.ended" && session && data?.known === true) accounts.ended(session); });
        // Sessions outlive the server that counted them.
        for (const {id} of context.projects.list(true)) {
            const open = await context.owner.call("list",{project:id}).catch(() => undefined);
            if (open) accounts.recount(open.sessions.filter(s => s.state === "running"));
        }
        accounts.settle();
    },stop() { stop?.(); },actions:{
        accountList:action(z.strictObject({}),() => accounts.list()),
        accountUsage:action(z.strictObject({}),() => accounts.refresh()),
        accountPreview:action(z.strictObject({change}),input => accounts.preview(input.change)),
        accountApply:action(z.strictObject({requestId:z.uuid(),stamp:z.string().length(64),change}),input =>
            context.operations.run(input.requestId,"account:" + JSON.stringify([input.change,input.stamp]),async () => {
                await accounts.apply(input.change,input.stamp);
                return {applied:true};
            })),
    }};
};
export const createAccountFeature: FeatureFactory = accountFeature();
