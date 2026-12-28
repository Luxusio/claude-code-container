/** Where the programs of a container keep what they know about devices of their own. The host never has this folder. */
/** Which path of this computer the SSH agent had that a container was made with. */
export const SSH_AGENT_LABEL = "ccc.ssh-agent";
export const CONTAINER_DEVICES_CONTAINER_DIR = "/home/ccc/.ccc/own-devices";

export interface BindMountArgumentOptions {
    readonly?: boolean;
    sourceNamespace?: "client" | "daemon";
}

export interface ContainerLaunchLabConfig {
    status: "ready" | "unsupported";
    stateVolumeName: string;
    stateContainerDir: string;
    kvmDevicePath?: string;
    kvmGroupId?: number;
    networkMode: "user";
    unsupportedReason?: string;
}

export interface ContainerLaunchOptions<Identity> {
    containerName: string;
    fullPath: string;
    projectMountPath: string;
    /** The project and `extraMounts` are attached after the start. */
    foldersLater?: boolean;
    profile?: string;
    credentialMounts: Array<{ hostPath: string; containerPath: string }>;
    gitIdentityMounts?: Array<{ hostPath: string; containerPath: string }>;
    claudeJsonFile: string | null;
    miseVolumeName: string;
    codexPackagesVolumeName?: string;
    identity?: Identity;
    pidsLimit: string;
    imageName: string;
    hostSshDir: string | null;
    managerSocket?: boolean;
    sshAgentSocket: string | null;
    /** The engine names the source of a mount in a way that does not tell which path it was. */
    sshAgentLabel?: boolean;
    extraMounts?: Array<{
        readonly?: boolean;
        hostPath: string;
        containerPath: string;
    }>;
    projectMountIdentity?: string;
    /**
     * Optional in-container QEMU/KVM contract. Despite the historical
     * `labRunner` name, this is now used for ordinary containers too so
     * the device-lab Linux VM backend can run from the default CCC container.
     */
    labRunner?: ContainerLaunchLabConfig | null;
    deviceLabStateHostDir?: string;
    deviceLabOwnerId?: string;
    containerDevicesHostDir?: string;
    deviceLabOwnerAuthFile?: string;
    deviceLabMountIdentity?: string;
    /**
     * Tells the in-container entrypoint to install the iptables NAT REDIRECT
     * and start ccc-proxy. Set on Docker Desktop / WSL2 / podman-machine
     * flavors where --network host doesn't actually share the host loopback;
     * left unset on docker-native and rootful podman where it does.
     */
    proxyEnabled?: boolean;
    /** The runtime keeps containers in a VM (Docker Desktop, podman machine), independent of the proxy opt-out. */
    containerHostRemote?: boolean;
    /** Network that gives the container its own ports and displays; the host network when absent. */
    isolatedNetwork?: string;
}

export type ContainerLaunchOperation =
    | { kind: "bind"; source: string; destination: string; readonly?: boolean }
    | { kind: "socket" }
    | { kind: "tmpfs"; destination: string; mode: number; noexec: boolean; nosuid: boolean; nodev: boolean }
    | { kind: "execution"; workdir: string; pidsLimit: string }
    | { kind: "runtime-extras" }
    | { kind: "ssh-command" }
    | { kind: "env"; key: string; value: string }
    | { kind: "device"; source: string; destination: string }
    | { kind: "group"; id: number }
    | { kind: "management-labels"; projectPath: string; profile: string; cliVersion: string }
    | { kind: "label"; key: string; value: string };

export interface ContainerLaunchPlan {
    containerName: string;
    hostname: string;
    imageName: string;
    network: string;
    init: true;
    seccomp: "unconfined";
    capabilities: string[];
    droppedCapabilities: string[];
    operations: ContainerLaunchOperation[];
}
