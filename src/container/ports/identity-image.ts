import type { ContainerIdentity, IdentityImageObservation } from "../domain/identity-image.js";

export interface IdentityImagePorts {
    labelsDigest(serializedLabels: string): string;
    withIdentityLock(key: string, operation: () => string): string;
    inspectImage(name: string): IdentityImageObservation | null;
    observeAccount(image: IdentityImageObservation): string;
    tagBase(baseImageId: string, baseTag: string): undefined;
    buildImage(baseTag: string, name: string, identity: ContainerIdentity, labels: Record<string, string>): undefined;
    removeDerivedImage(name: string): undefined;
    /** Removes images that were made for earlier versions of CCC and that no container uses. */
    removeOutdatedImages(currentName: string, labels: Record<string, string>): undefined;
}
