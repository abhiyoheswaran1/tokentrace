import { createCliContext } from "./context.js";
import { runCliCommand } from "./commands.js";
import { shouldEmitWorkHint, stripWorkHintFlag, WORK_HINT_LINE } from "./work-hint.js";

export async function runCli(binMetaUrl: string): Promise<void> {
  try {
    const { args, noWorkHint } = stripWorkHintFlag(process.argv.slice(2));
    const context = createCliContext({ binMetaUrl });
    await runCliCommand(context, args);
    if (shouldEmitWorkHint({ args, noWorkHint, env: process.env, exitCode: process.exitCode })) {
      console.log(WORK_HINT_LINE);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
