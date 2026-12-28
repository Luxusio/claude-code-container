import type { ContainerExecPorts } from "../../container/ports/container-exec.js";
import { projectToolsTrusted } from "../adapters/mise.js";
import { CccError } from "../../failure/domain/index.js";

/** Codex of a session of the page starts through a program of CCC. Everything else about its start stays as it is. */
export function linkedCodexPorts<Prepared extends {command: string[]}>(native: ContainerExecPorts<Prepared>, link: string): ContainerExecPorts<Prepared> {
    return {...native,prepareCodexCommand(prepared) {
        const result = native.prepareCodexCommand(prepared);
        if (result.ok) prepared.command = ["node",link,...prepared.command];
        return result;
    }};
}

/** Agents of the page join the container that the user prepared. They never replace one,
 *  and mise reads the files of the project only if the user trusted them in this container. */
export function preparedContainerPorts<Prepared>(native: ContainerExecPorts<Prepared>, expected: string | undefined, trusted = projectToolsTrusted): ContainerExecPorts<Prepared> {
    let joined: string | undefined;
    return {...native,
        ensureProjectTools:async () => undefined,
        installProjectTools() { /* The user trusts and installs mise tools. */ },
        containerStatus(name) {
            const status = native.containerStatus(name);
            if (expected !== undefined && (!status.running || status.containerId !== expected)) throw new CccError("environment-not-ready", "The prepared container of this project no longer runs. Nothing was started. Check it under execution environments.");
            joined = status.running ? status.containerId ?? undefined : undefined;
            return status;
        },
        prepareContainer(restriction) {
            // An image that is missing or older than this CCC does not matter to a container that runs. Only the user updates it.
            const startup = native.prepareContainer(joined === undefined || (restriction && "existingContainerId" in restriction) ? restriction : {...restriction,joinedContainerId:joined});
            return {...startup,start:(path,ensureDirectories,options) => startup.start(path,ensureDirectories,{...options,replacementGuard:() => false})};
        },
        prepareCommand(intent) {
            const environment = intent.environment.filter(([key]) => key !== "MISE_TRUSTED_CONFIG_PATHS");
            // Containers of earlier CCC versions carry this variable themselves.
            environment.push(["MISE_TRUSTED_CONFIG_PATHS",""]);
            if (!trusted(intent.target,intent.workdir)) {
                // `mise exec`, which starts some CLIs, would trust and run the files by itself.
                environment.push(["MISE_IGNORED_CONFIG_PATHS",intent.workdir]);
                console.error("[ccc] mise files of this project are not trusted, so this session ignores them. Review them, then run mise trust and mise install in a shell.");
            }
            return native.prepareCommand({...intent,environment});
        },
    };
}
