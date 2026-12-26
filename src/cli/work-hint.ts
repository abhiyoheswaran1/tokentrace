export const WORK_HINT_LINE =
  "Using this at work? https://www.baseframelabs.com/team (set BASEFRAME_NO_WORK_HINT=1 to hide)";

const CI_ENV_VARS = [
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "CIRCLECI",
  "BUILDKITE",
  "JENKINS_URL",
  "TF_BUILD"
] as const;

const DISABLED_HINT_VALUES = new Set(["1", "true", "yes"]);

const SUPPRESSED_COMMANDS = new Set([
  "serve",
  "mcp",
  "chatgpt-app",
  "run",
  "statusline",
  "watch",
  "help",
  "--help",
  "-h",
  "--version",
  "-v"
]);

const SUPPRESSED_FLAGS = new Set([
  "--no-work-hint",
  "--json",
  "--format",
  "--markdown",
  "--html",
  "--csv",
  "--quiet",
  "--help",
  "-h",
  "--version",
  "-v"
]);

export interface WorkHintArgSplit {
  args: string[];
  noWorkHint: boolean;
}

export type WorkHintEnv = Readonly<Record<string, string | undefined>>;

export interface ShouldEmitWorkHintOptions {
  args: readonly string[];
  noWorkHint?: boolean;
  env?: WorkHintEnv;
  exitCode?: number | string | null;
}

function isTruthyCiValue(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && normalized !== "0" && normalized !== "false";
}

export function isCiEnvironment(env: WorkHintEnv = process.env): boolean {
  return CI_ENV_VARS.some((name) => isTruthyCiValue(env[name]));
}

export function isWorkHintDisabledByEnv(env: WorkHintEnv = process.env): boolean {
  const value = env.BASEFRAME_NO_WORK_HINT;
  if (value === undefined) return false;
  return DISABLED_HINT_VALUES.has(value.trim().toLowerCase());
}

export function stripWorkHintFlag(rawArgs: readonly string[]): WorkHintArgSplit {
  const args: string[] = [];
  let noWorkHint = false;
  let passthrough = false;

  for (const arg of rawArgs) {
    if (!passthrough && arg === "--") {
      passthrough = true;
      args.push(arg);
      continue;
    }

    if (!passthrough && arg === "--no-work-hint") {
      noWorkHint = true;
      continue;
    }

    args.push(arg);

    // Do not strip arguments meant for the wrapped command in `tokentrace run <cmd> ...`.
    if (!passthrough && args.length === 1 && arg === "run") {
      passthrough = true;
    }
  }

  return { args, noWorkHint };
}

export function shouldEmitWorkHint({
  args,
  noWorkHint = false,
  env = process.env,
  exitCode = 0
}: ShouldEmitWorkHintOptions): boolean {
  if (noWorkHint) return false;
  if (exitCode !== null && exitCode !== undefined && Number(exitCode) !== 0) return false;
  if (isCiEnvironment(env)) return false;
  if (isWorkHintDisabledByEnv(env)) return false;

  const command = args[0];
  if (!command || SUPPRESSED_COMMANDS.has(command)) return false;

  // `tokentrace pricing refresh` with no extra flags defaults to `--json` in commands.ts.
  if ((command === "pricing" || command === "prices") && args[1] === "refresh" && args.length === 2) {
    return false;
  }

  // `tokentrace report` defaults to Markdown output unless `--list-saved` is used.
  if (command === "report" && !args.includes("--list-saved")) {
    return false;
  }

  for (const arg of args) {
    if (SUPPRESSED_FLAGS.has(arg) || arg.startsWith("--format=")) {
      return false;
    }
  }

  return true;
}
