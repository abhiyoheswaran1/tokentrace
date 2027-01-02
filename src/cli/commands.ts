import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { help } from "./help.js";
import { initializeDatabase, runNodeScript } from "./runtime.js";
import { serve } from "./serve.js";
import type { CliContext } from "./context.js";

const VALUE_FLAGS = new Set([
  "--metric",
  "--group-by",
  "--sort",
  "--top",
  "--range",
  "--from",
  "--to",
  "--model",
  "--project",
  "--tool",
  "--since",
  "--type",
  "--saved",
  "--format",
  "--out",
  "--source-file",
  "--transcript-path",
  "--interval",
  "--parser",
  "--note"
]);

function isHelpRequest(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") return false;
    if (arg === "--help" || arg === "-h") return true;
    if (arg !== undefined && VALUE_FLAGS.has(arg)) {
      index += 1;
    }
  }
  return false;
}

async function printScriptHelp(
  context: CliContext,
  scriptName: string,
  args: readonly string[]
): Promise<boolean> {
  if (!isHelpRequest(args)) return false;
  await runNodeScript(context, scriptName, args, { env: process.env });
  return true;
}

async function scan(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "scan", args)) return;
  await initializeDatabase(context, { quiet: true });
  await runNodeScript(context, "scan", args);
}

async function agent(context: CliContext, args: readonly string[]): Promise<void> {
  await runNodeScript(context, "agent", args);
}

async function roadmap(context: CliContext, args: readonly string[]): Promise<void> {
  await runNodeScript(context, "roadmap", args, { env: process.env });
}

async function mcp(context: CliContext, args: readonly string[]): Promise<void> {
  if (args.length) {
    if (args[0] === "selftest" && (args.length === 1 || (args.length === 2 && args[1] === "--json"))) {
      await runNodeScript(context, "mcp", args);
      return;
    }
    console.error("Usage: tokentrace mcp");
    console.error("   or: tokentrace mcp selftest --json");
    process.exit(1);
  }
  await runNodeScript(context, "mcp", []);
}

async function chatGptApp(context: CliContext, args: readonly string[]): Promise<void> {
  await runNodeScript(context, "chatgpt-app", args);
}

async function doctor(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "doctor", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "doctor", args);
}

async function preflight(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "preflight", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "preflight", args);
}

async function evidence(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "evidence", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "evidence", args);
}

async function exportCommand(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "export", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "export", args);
}

async function digest(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "digest", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "digest", args);
}

async function report(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "report", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "report", args);
}

async function review(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "review", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "review", args);
}

async function insights(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "insights", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "insights", args);
}

async function repair(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "repair", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "repair", args);
}

async function anomalies(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "anomalies", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "anomalies", args);
}

async function query(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "query", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "query", args);
}

async function refreshPrices(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "pricing-refresh", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "pricing-refresh", args.length ? args : ["--json"]);
}

async function status(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "status", args)) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "status", args);
}

async function statusLine(context: CliContext, args: readonly string[]): Promise<void> {
  if (args[0] === "--help" || args[0] === "-h") {
    await runNodeScript(context, "status", ["--help"], { env: process.env });
    return;
  }
  if (args[0] === "claude") {
    await runNodeScript(context, "status", ["statusline", "claude", ...args.slice(1)], { env: process.env });
    return;
  }
  if (args[0] === "setup" && args[1] === "claude") {
    await runNodeScript(context, "status", ["setup", "claude", ...args.slice(2)], { env: process.env });
    return;
  }

  console.error("Usage: tokentrace statusline claude");
  console.error("   or: tokentrace statusline setup claude");
  process.exit(1);
}

async function watch(context: CliContext, args: readonly string[]): Promise<void> {
  if (await printScriptHelp(context, "status", ["watch", ...args])) return;
  await initializeDatabase(context, { quiet: true, refreshPrices: false });
  await runNodeScript(context, "status", ["watch", ...args]);
}

function resetUsage(): string {
  return `Usage: tokentrace reset [--yes]

Options:
  --yes        Skip confirmation prompt
  -h, --help   Print reset help`;
}

async function reset(context: CliContext, args: readonly string[]): Promise<void> {
  let help = false;
  let yes = false;

  for (const arg of args) {
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--yes") {
      yes = true;
      continue;
    }
    if (arg.startsWith("-")) {
      console.error(`Unknown option: ${arg}`);
    } else {
      console.error(`Unknown argument: ${arg}`);
    }
    console.error(resetUsage());
    process.exit(1);
  }

  if (help) {
    console.log(resetUsage());
    return;
  }

  await initializeDatabase(context, { quiet: true });
  if (!yes) {
    const rl = createInterface({ input, output });
    let answer: string;
    try {
      answer = await rl.question(
        "Reset TokenTrace imported data and scan history? Settings and pricing will be kept. Continue? [y/N] "
      );
    } finally {
      rl.close();
    }
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log("Reset cancelled.");
      return;
    }
  }
  await runNodeScript(context, "reset", []);
}

function looksStructured(text: string): object | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 100_000) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // Not structured JSON.
  }
  return null;
}

async function runWrapped(context: CliContext, args: readonly string[]): Promise<void> {
  const [command, ...commandArgs] = args;
  if (command === undefined) {
    console.error("Usage: tokentrace run <command> [args...]");
    process.exit(1);
  }

  const env = context.runtimeEnv();
  fs.mkdirSync(path.join(env.TOKENTRACE_APP_DATA_DIR, "wrapper-runs"), {
    recursive: true
  });

  const startedAt = new Date();
  let stdoutBytes = 0;
  let stderrBytes = 0;
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];

  const child = spawn(command, commandArgs, {
    cwd: context.invocationCwd,
    env: process.env,
    stdio: ["inherit", "pipe", "pipe"],
    shell: process.platform === "win32"
  });

  child.stdout.on("data", (chunk: Buffer) => {
    stdoutBytes += chunk.length;
    if (stdoutBytes <= 100_000) stdoutChunks.push(chunk);
    process.stdout.write(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderrBytes += chunk.length;
    if (stderrBytes <= 100_000) stderrChunks.push(chunk);
    process.stderr.write(chunk);
  });

  const exitCode = await new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });

  const endedAt = new Date();
  const durationMs = endedAt.getTime() - startedAt.getTime();
  const stdoutSample = Buffer.concat(stdoutChunks).toString("utf8");
  const structuredOutput = looksStructured(stdoutSample);
  const sessionId = `wrapper-${randomUUID()}`;
  const record = {
    timestamp: endedAt.toISOString(),
    session_id: sessionId,
    role: "tool",
    type: "tokentrace.wrapper_run",
    cwd: context.invocationCwd,
    content: `Wrapper run for ${command} completed in ${durationMs}ms with ${stdoutBytes} stdout bytes and ${stderrBytes} stderr bytes.`,
    command,
    args: commandArgs,
    duration_ms: durationMs,
    stdout_bytes: stdoutBytes,
    stderr_bytes: stderrBytes,
    exit_code: exitCode,
    structured_output_detected: Boolean(structuredOutput),
    structured_output_preview: structuredOutput ?? undefined
  };
  const logPath = path.join(env.TOKENTRACE_APP_DATA_DIR, "wrapper-runs", "runs.jsonl");
  fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`);

  console.log("");
  console.log("TokenTrace wrapper summary");
  console.log(`Duration: ${durationMs}ms`);
  console.log(`stdout bytes: ${stdoutBytes}`);
  console.log(`stderr bytes: ${stderrBytes}`);
  console.log(`exit code: ${exitCode}`);
  console.log(`diagnostic log: ${logPath}`);

  process.exit(exitCode);
}

export async function runCliCommand(
  context: CliContext,
  rawArgs: readonly string[] = process.argv.slice(2)
): Promise<void> {
  const effectiveArgs = rawArgs.length === 0 && !process.stdin.isTTY ? ["statusline", "claude"] : rawArgs;
  const [command = "serve", ...args] = effectiveArgs;

  if (command === "--help" || command === "-h" || command === "help") {
    console.log(help());
    return;
  }
  if (command === "--version" || command === "-v") {
    console.log(context.packageJson.version);
    return;
  }
  if (command === "serve") {
    await serve(context, args);
    return;
  }
  if (command === "agent" || command === "capabilities") {
    await agent(context, args);
    return;
  }
  if (command === "roadmap") {
    await roadmap(context, args);
    return;
  }
  if (command === "mcp") {
    await mcp(context, args);
    return;
  }
  if (command === "chatgpt-app") {
    await chatGptApp(context, args);
    return;
  }
  if (command === "scan") {
    await scan(context, args);
    return;
  }
  if (command === "doctor") {
    await doctor(context, args);
    return;
  }
  if (command === "preflight") {
    await preflight(context, args);
    return;
  }
  if (command === "evidence") {
    await evidence(context, args);
    return;
  }
  if (command === "export") {
    await exportCommand(context, args);
    return;
  }
  if (command === "digest") {
    await digest(context, args);
    return;
  }
  if (command === "report") {
    await report(context, args);
    return;
  }
  if (command === "review") {
    await review(context, args);
    return;
  }
  if (command === "insights") {
    await insights(context, args);
    return;
  }
  if (command === "repair") {
    await repair(context, args);
    return;
  }
  if (command === "anomalies") {
    await anomalies(context, args);
    return;
  }
  if (command === "query") {
    await query(context, args);
    return;
  }
  if (command === "status") {
    await status(context, args);
    return;
  }
  if (command === "statusline") {
    await statusLine(context, args);
    return;
  }
  if (command === "watch") {
    await watch(context, args);
    return;
  }
  if ((command === "pricing" || command === "prices") && args[0] === "refresh") {
    await refreshPrices(context, args.slice(1));
    return;
  }
  if (command === "run") {
    await runWrapped(context, args);
    return;
  }
  if (command === "reset") {
    await reset(context, args);
    return;
  }

  console.error(`Unknown command: ${command}\n`);
  console.error(help());
  process.exit(1);
}
