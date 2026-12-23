import { createAccountFeature } from "../../account/presentation/feature.js";
import { createMessageFeature } from "../../agent/presentation/feature.js";
import { createAutomationFeature } from "../../automation/presentation/feature.js";
import { createDashboardFeature } from "../../dashboard/presentation/feature.js";
import { createEnvironmentFeature } from "../../environment/presentation/feature.js";
import { createExtensionFeature } from "../../extension/presentation/feature.js";
import { createGitFeature } from "../../git/presentation/feature.js";
import { createInboxFeature } from "../../inbox/presentation/feature.js";
import { createIntegrationFeature } from "../../integration/presentation/feature.js";
import { createPluginFeature } from "../../plugin/presentation/feature.js";
import { createRepositoryFeature } from "../../repository/presentation/feature.js";
import { createSystemFeature } from "../../system/presentation/feature.js";
import type { FeatureFactory } from "../presentation/feature.js";

/** Created in this order, so a feature may look up the services of an earlier one at once. */
export const features: FeatureFactory[] = [createExtensionFeature,createPluginFeature,createInboxFeature,createAccountFeature,createRepositoryFeature,
    createGitFeature,createAutomationFeature,createIntegrationFeature,createDashboardFeature,
    createEnvironmentFeature,createMessageFeature,createSystemFeature];
