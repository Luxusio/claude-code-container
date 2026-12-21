import { z } from "zod";
import { action, type FeatureFactory } from "../../server/presentation/feature.js";
import { createAccounts } from "../application/index.js";
import { nativeAccountPorts, stillSignedIn } from "../composition/native.js";
import type { Change, Runtime } from "../domain/index.js";
import type { AccountPorts } from "../ports/index.js";

const profile = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/), runtime = z.enum(["claude","codex","antigravity"]);
const alias = z.string().trim().min(1).max(60), account = z.uuid();
const change: z.ZodType<Change> = z.discriminatedUnion("kind",[
    z.strictObject({kind:z.literal("connect"),profile,runtime,source:profile,alias}),
    z.strictObject({kind:z.literal("disconnect"),profile,account}),
    z.strictObject({kind:z.literal("order"),profile,accounts:z.array(account).max(100)}),
    z.strictObject({kind:z.literal("rename"),account,alias}),
    z.strictObject({kind:z.literal("separate"),profile,separate:z.boolean()}),
    z.strictObject({kind:z.literal("create"),profile}),
]);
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
        async capacity(name,kind) {
            // A shell needs no account.
            return isRuntime(kind) ? accounts.capacity(name,kind) : {available:true};
        },
        async usageOf(id) {
            const found = await accounts.usageById(id);
            return found && {state:found.state,windows:found.windows};
        },
        assign:request => accounts.assign(request),
    };
    return {actions:{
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
