import { createAccountFeature } from "./account/presentation/feature.js";
import { createMessageFeature } from "./agent/presentation/feature.js";
import { createAppletFeature } from "./applet/presentation/feature.js";
import { createAssistantFeature } from "./assistant/presentation/feature.js";
import { createAutomationFeature } from "./automation/presentation/feature.js";
import { createBoardFeature } from "./board/presentation/feature.js";
import { createBorrowFeature } from "./borrow/presentation/feature.js";
import { createDashboardFeature } from "./dashboard/presentation/feature.js";
import { createEnvironmentFeature } from "./environment/presentation/feature.js";
import { createGitFeature } from "./git/presentation/feature.js";
import { createInboxFeature } from "./inbox/presentation/feature.js";
import { createIntegrationFeature } from "./integration/presentation/feature.js";
import { createLiveFeature } from "./live/presentation/feature.js";
import { createPluginFeature } from "./plugin/presentation/feature.js";
import { createRepositoryFeature } from "./repository/presentation/feature.js";
import { createSystemFeature } from "./system/presentation/feature.js";
import { createTalkFeature } from "./talk/presentation/feature.js";
import { createTaskFeature } from "./task/presentation/feature.js";
import { createThreadFeature } from "./thread/presentation/feature.js";
import { createToolFeature } from "./tool/presentation/feature.js";
import type { FeatureFactory } from "./server/presentation/feature.js";

/** The list stands outside of every feature, so that the server needs none of them by name.
 *  Created in this order, so a feature may look up the services of an earlier one at once. */
export const features: FeatureFactory[] = [createPluginFeature,createInboxFeature,createTaskFeature,createAccountFeature,createRepositoryFeature,
    createGitFeature,createAutomationFeature,createIntegrationFeature,createBoardFeature,createAppletFeature,createAssistantFeature,createThreadFeature,createDashboardFeature,
    createEnvironmentFeature,createBorrowFeature,createLiveFeature,createTalkFeature,createMessageFeature,createSystemFeature,createToolFeature];
/** Automations and the connected services with their issues are still being made. Without `CCC_AUTOMATION=1` the server does not create them:
 *  nothing starts by itself, no tool or page offers them, and what they saved stays as it is. */
export const withAutomation = () => process.env.CCC_AUTOMATION === "1";
export const offered = () => features.filter(f => withAutomation() || f !== createAutomationFeature && f !== createIntegrationFeature && f !== createAppletFeature);
