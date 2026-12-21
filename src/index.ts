/** Bundle entry for all three actions. Each action's `index.js` calls `run` with its name. */
import { main as assess } from "./assess/main.js";
import { ActionError, errorMessage } from "./core/errors.js";
import { actionsLogger, fail } from "./core/logger.js";
import { main as findings } from "./findings/main.js";
import { main as verifyFix } from "./verify-fix/main.js";

const ACTIONS = { assess, findings, "verify-fix": verifyFix } as const;

export type ActionName = keyof typeof ACTIONS;

/** Run one action and report any error as the step's failure. */
export async function run(action: ActionName): Promise<void> {
  try {
    await ACTIONS[action]();
  } catch (error) {
    if (!(error instanceof ActionError) && error instanceof Error && error.stack)
      actionsLogger.debug(error.stack);
    fail(errorMessage(error));
  }
}
