import type { ContainerLaunchOptions } from "../domain/container-launch-arguments.js";

export interface ContainerLaunchArgumentPorts<Identity> {
    observeHostFacts(options: ContainerLaunchOptions<Identity>): {
        ownerDirectory?: string;
    };
    identityLabels(identity: Identity): Array<[string, string]>;
    readCliVersion(): string;
    readProjectMountIdentityLabel(): string;
    readFoldersLabel(): string;
    readDeviceLabMountIdentityLabel(): string;
    readCodexPackagesVolumeName(): string;
    readCodexPackagesContainerDir(): string;
    readBrokerAuthContainerFile(): string;
}

