import { z } from "zod";
import { factsOf } from "../../agent/domain/index.js";
import { collectQuota } from "../../credentials/adapters/quota.js";
import type { Provider as QuotaProvider, Quota } from "../../credentials/domain/quota.js";
import { applySettings, portableSettings, previewSettings, settingsProblem } from "../../home/presentation/settings.js";
import { listProfiles } from "../../profile.js";
import { missingAgents } from "../../server/adapters/environments.js";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, type FeatureFactory } from "../../server/presentation/feature.js";

const invalid = () => new ServerError("invalid","The settings have an invalid format or value.");

/** Settings, choices for a new session, and the quota bar below a session. */
export const createPageFeature = (load = collectQuota, now = Date.now): FeatureFactory => ({sessions,services}) => {
    const cache = new Map<QuotaProvider,{until: number; data: Promise<{rows: Quota[]; at: number}>}>();
    function quota(provider: QuotaProvider) {
        const known = cache.get(provider);
        if (known && known.until > now()) return known.data;
        const data = load([provider]).then(rows => ({rows:rows.filter(r => r.provider === provider),at:now()}));
        cache.set(provider,{until:now() + 60000,data});
        data.catch(() => { if (cache.get(provider)?.data === data) cache.delete(provider); });
        return data;
    }
    return {actions:{
        pageOptions:reading(z.strictObject({}),() => {
            const {defaultTool,inbox} = portableSettings();
            return {profiles:services.accounts?.profiles() ?? listProfiles().map(id => ({id,name:id})),
                defaultTool,missing:missingAgents(),refreshSeconds:inbox.refreshSeconds};
        }),
        pageSettings:reading(z.strictObject({}),() => ({...portableSettings(),...settingsProblem()})),
        pageSettingsPreview:reading(z.strictObject({candidate:z.unknown()}),({candidate}) => {
            try { return previewSettings(candidate); } catch { throw invalid(); }
        }),
        pageSettingsApply:action(z.strictObject({candidate:z.unknown(),expected:z.unknown()}),({candidate,expected}) => {
            try { previewSettings(candidate); previewSettings(expected); } catch { throw invalid(); }
            try { return applySettings(candidate,expected); }
            catch { throw new ServerError("changed","The settings changed since the preview. Review them again."); }
        }),
        pageUsage:reading(z.strictObject({project:z.uuid(),session:z.uuid()}),async ({project,session}) => {
            const found = (await sessions.list(project)).sessions.find(s => s.id === session);
            if (!found) throw new ServerError("not-found","Refresh the session list.");
            const {runtime} = found.refs, provider = factsOf(runtime)?.tool;
            if (!provider) throw new ServerError("unsupported","This session has no account.");
            const {warningPercent} = portableSettings().usage;
            // The profile of a session does not say which account was chosen for it. Only a confirmed account counts.
            const account = services.accounts?.accountOf(session);
            if (account) {
                const own = await services.accounts?.usageOf?.(account.account);
                return {runtime,at:now(),warningPercent,account:account.label,accounts:own ? [{profile:account.label,state:own.state,windows:own.windows}] : []};
            }
            // Claude says this itself, so there is nobody to ask and no other account to show.
            if (provider === "claude") {
                const {environment,profile} = "environment" in found.refs ? found.refs : {}, own = environment && await services.accounts?.usageAt?.({runtime,...(environment === "docker" ? {profile} : {})});
                return {runtime,at:now(),warningPercent,...(own ? {account:own.label,accounts:[{profile:own.label,state:own.state,windows:own.windows}]} : {accounts:[]})};
            }
            const {rows,at} = await quota(provider);
            return {runtime,at,warningPercent,accounts:rows.map(({profile,state,windows}) => ({profile,state,windows}))};
        }),
    }};
};
