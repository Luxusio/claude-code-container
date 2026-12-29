import { createContainerExistingLifecycle } from "../../container/application/container-existing-lifecycle.js";
import type { ContainerExistingLifecyclePorts, ContainerExistingLifecycleRequest, ContainerExistingLifecycleResult } from "../../container/ports/container-existing-lifecycle.js";

declare const ports: ContainerExistingLifecyclePorts;
declare const request: ContainerExistingLifecycleRequest;
const result: ContainerExistingLifecycleResult = createContainerExistingLifecycle(ports).run(request);
// @ts-expect-error Only a container that was joined has an ID to go on with.
void result.containerId;
// @ts-expect-error Nothing is made anew without somebody who can refuse it.
createContainerExistingLifecycle(ports).run({ containerName: "name", replacementGuard: () => true });
// @ts-expect-error A promise cannot say that nobody else uses the container.
createContainerExistingLifecycle(ports).run({ ...request, replacementGuard: async () => true });
// @ts-expect-error A promise is no removal that has happened.
createContainerExistingLifecycle({ ...ports, remove: async () => undefined });
// @ts-expect-error A container that is left alone is not gone on with.
createContainerExistingLifecycle({ ...ports, leave: () => undefined });
