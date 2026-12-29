import { isAbsolute, relative } from "node:path";
import { cccHome } from "../../home-layout.js";

/** Where Docker or Podman is, and which of them the user chose. */
const ofContainers = ["CCC_RUNTIME","CCC_RUNTIME_SOCKET","CCC_DOCKER_SOCKET","DOCKER_CONTEXT","DOCKER_HOST","DOCKER_CONFIG","DOCKER_TLS","DOCKER_TLS_VERIFY","DOCKER_CERT_PATH",
    "DOCKER_API_VERSION","CONTAINER_HOST","CONTAINER_CONNECTION","CONTAINER_SSHKEY"];
/** Where the CLIs keep their conversations and settings. */
const ofTools = ["CLAUDE_CONFIG_DIR","CODEX_HOME","GEMINI_CLI_HOME","OPENCODE_DB","XDG_CONFIG_HOME","XDG_DATA_HOME"];
/** A session of CCC gives its programs the folder of its account. A server that was started in there must not keep that one for ever. */
const isOwn = (path: string) => { const way = relative(cccHome(),path); return way === "" || !way.startsWith("..") && !isAbsolute(way); };
/** The variables that a server needs which no shell has started. Nothing else is copied than what names a place, because the environment may hold keys. */
export const keptPlaces = (environment: NodeJS.ProcessEnv): [name: string, value: string][] => [...ofContainers,...ofTools].flatMap(name => {
    const value = environment[name];
    return value && !(ofTools.includes(name) && isOwn(value)) ? [[name,value] as [string,string]] : [];
});
