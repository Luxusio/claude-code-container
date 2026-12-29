import { randomUUID } from "node:crypto";
import { z } from "zod";
import { runningContainer } from "../../server/adapters/containers.js";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, type FeatureFactory } from "../../server/presentation/feature.js";
import { connectScreen, listScreens } from "../adapters/container.js";
import { createLiveViews } from "../application/views.js";

const session = {project:z.uuid(),session:z.uuid()}, view = {view:z.uuid()};
/** Only the kinds. The program beside the screen checks everything in them. */
const request = z.looseObject({type:z.enum(["move","press","release","wheel","key","text","inspect","resize","answer"])});

export const liveFeature = (screens = {list:listScreens,connect:connectScreen}, container = runningContainer): FeatureFactory => ({projects,sessions}) => {
    const views = createLiveViews({
        async place(project,id) {
            const found = (await sessions.list(project)).sessions.find(s => s.id === id);
            if (!found || found.source !== "ccc") throw new ServerError("not-found","Refresh the session list.");
            // `unknown`: the program of the terminals does not answer, and the session may well run.
            if (found.state === "exited" || found.state === "lost") return "ended";
            const {environment,profile,cwdRef} = found.refs;
            if (environment !== "docker") return "local";
            const root = projects.resolve(project,cwdRef).checkout.path;
            return container(root,root,profile === "default" ? undefined : profile);
        },
        ...screens,
        name:(place,screen) => place.containerId + " " + screen,
        id:randomUUID,
        later(milliseconds,run) { const timer = setTimeout(run,milliseconds); return () => clearTimeout(timer); },
        refuse:(code,message) => new ServerError(code,message),
    });
    return {
        actions:{
            liveList:reading(z.strictObject(session),({project,session}) => views.list(project,session)),
            liveOpen:action(z.strictObject({...session,screen:z.string().min(1).max(200)}),({project,session,screen}) => views.open(project,session,screen)),
            liveRead:reading(z.strictObject({...view,after:z.int().nonnegative(),wait:z.int().min(0).max(10_000)}),({view,after,wait}) => views.read(view,after,wait)),
            liveInput:action(z.strictObject({...view,requests:z.array(request).min(1).max(256)}),({view,requests}) => views.input(view,requests)),
            liveClose:action(z.strictObject(view),({view}) => views.close(view)),
        },
        stop:() => views.end(),
    };
};
export const createLiveFeature: FeatureFactory = liveFeature();
