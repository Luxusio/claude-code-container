import { z } from "zod";
import { factsOf } from "../../agent/domain/index.js";
import { applySettings, portableSettings, previewSettings, SettingsChanged, settingsProblem } from "../../home/presentation/settings.js";
import { listProfiles } from "../../profile.js";
import { missingAgents } from "../../server/adapters/environments.js";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, type FeatureFactory } from "../../server/presentation/feature.js";

const invalid = () => new ServerError("invalid","The settings have an invalid format or value.");

/** Settings, choices for a new session, and the quota bar below a session. */
export const createPageFeature = (now = Date.now): FeatureFactory => ({sessions,services}) => {
    return {actions:{
        pageOptions:reading(z.strictObject({}),() => {
            const {defaultTool,inbox} = portableSettings();
            return {profiles:services.accounts?.profiles() ?? listProfiles().map(id => ({id,name:id})),
                defaultTool,missing:missingAgents(),refreshSeconds:inbox.refreshSeconds,platform:process.platform};
        }),
        pageSettings:reading(z.strictObject({}),() => ({...portableSettings(),...settingsProblem()})),
        pageSettingsPreview:reading(z.strictObject({candidate:z.unknown()}),({candidate}) => {
            try { return previewSettings(candidate); } catch { throw invalid(); }
        }),
        pageSettingsApply:action(z.strictObject({candidate:z.unknown(),expected:z.unknown()}),({candidate,expected}) => {
            try { previewSettings(candidate); previewSettings(expected); } catch { throw invalid(); }
            try { return applySettings(candidate,expected); }
            catch (error) {
                if (error instanceof SettingsChanged) throw new ServerError("changed","The settings changed since the preview. Review them again.");
                throw error;
            }
        }),
        pageUsage:reading(z.strictObject({project:z.uuid(),session:z.uuid()}),async ({project,session}) => {
            const found = (await sessions.list(project)).sessions.find(s => s.id === session);
            if (!found) throw new ServerError("not-found","Refresh the session list.");
            const {runtime} = found.refs;
            if (!factsOf(runtime)) throw new ServerError("unsupported","This session has no account.");
            const {warningPercent} = portableSettings().usage, about = {runtime,at:now(),warningPercent};
            const chosen = services.accounts?.accountOf(session);
            const {environment,profile} = "environment" in found.refs ? found.refs : {};
            // A CLI says this itself while it runs, so there is nobody to ask and no other account to show.
            const own = chosen ? await services.accounts?.usageOf?.(chosen.account)
                : environment && await services.accounts?.usageAt?.({runtime,...(environment === "docker" ? {profile} : {})});
            if (!own) return {...about,...(chosen ? {account:chosen.label} : {}),accounts:[]};
            const label = chosen?.label ?? ("label" in own ? own.label : "");
            return {...about,account:label,accounts:[{profile:label,state:own.state,windows:own.windows}]};
        }),
    }};
};
