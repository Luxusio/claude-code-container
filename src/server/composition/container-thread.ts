// The thread of the server that waits for Docker. It looks for the container engine only once, so `containers.ts` starts another one from time to time.
import "@ccc/device-lab/program-search.js";
import { parentPort } from "node:worker_threads";
import { engine, preparedContainer, runningContainer } from "../adapters/container-lookup.js";
import type { Answer, Question } from "../adapters/containers.js";
import { ServerError } from "../adapters/errors.js";
import { engineGlanceMs, waitForEngineAtMost } from "../../runtime/adapters/engine-wait.js";

waitForEngineAtMost(engineGlanceMs);

const looks = {engine,running:runningContainer,prepared:preparedContainer};
parentPort!.on("message",({id,look,place}: Question) => {
    let answer: Answer;
    try { answer = {id,value:looks[look](...place)}; }
    catch (error) {
        answer = {id,...(error instanceof ServerError ? {refused:{code:error.code,message:error.message}} : {failed:error instanceof Error ? error : new Error(String(error))})};
    }
    parentPort!.postMessage(answer);
});
