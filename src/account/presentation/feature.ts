import { z } from "zod";
import { runtimeFacts } from "../../agent/domain/index.js";
import { nobodyCanTell } from "../../server/application/operations.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { createAccounts } from "../application/index.js";
import { nativeAccountPorts, stillSignedIn } from "../composition/native.js";
import type { Change, Runtime } from "../domain/index.js";
import type { AccountPorts } from "../ports/index.js";

// The page offers the profiles that exist. Only the name of a new one is typed.
const profile = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/), newProfile = typed(profile,"소문자, 숫자, 점, 하이픈, 밑줄로 64자까지 쓸 수 있습니다.");
const runtime = z.enum(["claude","codex","antigravity"]), account = z.uuid();
const alias = typed(z.string().trim().min(1).max(60),"별칭은 1자부터 60자까지 쓸 수 있습니다.");
const change: z.ZodType<Change> = z.discriminatedUnion("kind",[
    z.strictObject({kind:z.literal("connect"),profile,runtime,source:profile,alias}),
    z.strictObject({kind:z.literal("disconnect"),profile,account}),
    z.strictObject({kind:z.literal("order"),profile,accounts:z.array(account).max(100)}),
    z.strictObject({kind:z.literal("rename"),account,alias}),
    z.strictObject({kind:z.literal("separate"),profile,separate:z.boolean()}),
    z.strictObject({kind:z.literal("create"),profile:newProfile}),
]);
const isRuntime = (value: string): value is Runtime => runtime.safeParse(value).success;

/** `ports` is replaced only by tests with stand-in logins, `again` (time until logins that could not be put back are tried again) only by tests. */
export const accountFeature = (ports?: (changed: () => void) => AccountPorts, again = 30_000): FeatureFactory => context => {
    const accounts = createAccounts((ports ?? nativeAccountPorts)(() => context.events.publish({type:"account.changed"})));
    context.services.accounts = {
        profiles:() => accounts.profiles().map(name => ({id:name,name})),
        accountOf(session) {
            const found = accounts.binding(session);
            if (!found || (found.usable === "cli" && !stillSignedIn(found.runtime,found.profile,found.identity))) return undefined;
            return {account:found.account,label:found.label,runtime:found.runtime};
        },
        conversation(session,id,place) { accounts.conversation(session,id,place && isRuntime(place.runtime) ? {...place,runtime:place.runtime} : undefined); },
        reported({profile,runtime},windows) { if (isRuntime(runtime)) accounts.reported({runtime,profile},windows); },
        usageAt:async ({profile,runtime}) => isRuntime(runtime) ? accounts.usageAt({runtime,profile}) : undefined,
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
        usage:async () => (await accounts.usageRows()).map(({runtime,...row}) => ({provider:runtimeFacts[runtime].tool,...row})),
    };
    let stop: (() => void) | undefined, retry: NodeJS.Timeout | undefined;
    /** A renewal can outlive the server that started it. Its login is put back as soon as it is over. */
    function settle() {
        clearTimeout(retry);
        if (!accounts.settle().length) return;
        retry = setTimeout(settleLater,again);
        retry.unref();
    }
    function settleLater() {
        try { settle(); }
        catch (error) { context.report(error); }
    }
    return {async start() {
        stop = context.events.subscribe(({type,session,data}) => { if (type === "session.ended" && session && data?.known === true) accounts.ended(session); });
        // Sessions outlive the server that counted them.
        for (const {id} of context.projects.list(true)) {
            const open = await context.owner.call("list",{project:id}).catch(() => undefined);
            if (open) accounts.recount(open.sessions.filter(s => s.state === "running"));
        }
        settle();
    },stop() {
        stop?.();
        clearTimeout(retry);
    },actions:{
        accountList:reading(z.strictObject({}),() => accounts.list()),
        // Can renew a login on the way.
        accountUsage:action(z.strictObject({}),() => accounts.refresh()),
        accountPreview:reading(z.strictObject({change}),input => accounts.preview(input.change)),
        accountApply:action(z.strictObject({requestId:z.uuid(),stamp:z.string().length(64),change}),input =>
            context.operations.run(input.requestId,"account:" + JSON.stringify([input.change,input.stamp]),async () => {
                await accounts.apply(input.change,input.stamp);
                // The change is saved. A login that could not go back does not make it fail.
                settleLater();
                return {applied:true};
            },nobodyCanTell)),
    }};
};
export const createAccountFeature: FeatureFactory = accountFeature();
