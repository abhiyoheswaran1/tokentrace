import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import getPort, { portNumbers } from "get-port";
import open from "open";
import { serveHelp } from "./help.js";
import { ensureDashboardBuild, initializeDatabase } from "./runtime.js";
import type { CliContext } from "./context.js";

export interface ServeOptions {
  help: boolean;
  hostname: string;
  port: number | null;
  openBrowser: boolean;
}

export interface ResolvedServePort {
  port: number;
  fixed: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parsePort(value: unknown): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid port: ${value}`);
  }
  return port;
}

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

export function isLoopbackHostname(hostname: unknown): boolean {
  return LOOPBACK_HOSTNAMES.has(String(hostname ?? "").trim().toLowerCase());
}

export function normalizeBindHostname(hostname: string): string {
  const trimmed = hostname.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function formatUrlHostname(hostname: string): string {
  const bindHost = normalizeBindHostname(hostname);
  return bindHost.includes(":") ? `[${bindHost}]` : bindHost;
}

export function formatServeUrl(hostname: string, port: number): string {
  return `http://${formatUrlHostname(hostname)}:${port}`;
}

/**
 * The dashboard ships no authentication, so binding it to anything other than
 * loopback exposes local AI usage data and the file-preview endpoints to the
 * network. Refuse non-loopback binds unless the operator explicitly opts in.
 */
export function assertHostnameAllowed(
  hostname: string,
  env: Record<string, string | undefined> = process.env
): void {
  if (isLoopbackHostname(hostname)) return;
  if (env.TOKENTRACE_ALLOW_REMOTE === "1") return;
  throw new Error(
    `Refusing to bind TokenTrace to non-loopback host "${hostname}". ` +
      "The dashboard has no authentication, so this would expose your local AI usage data " +
      "and file-preview endpoints to the network. " +
      "Re-run with --hostname 127.0.0.1, or set TOKENTRACE_ALLOW_REMOTE=1 to override (not recommended)."
  );
}

export function parseServeOptions(
  args: readonly string[],
  env: Record<string, string | undefined> = process.env
): ServeOptions {
  const envPort = env.TOKENTRACE_PORT || env.PORT;
  const options: ServeOptions = {
    help: false,
    hostname: env.TOKENTRACE_HOSTNAME || "127.0.0.1",
    port: envPort ? parsePort(envPort) : null,
    openBrowser: env.TOKENTRACE_NO_OPEN !== "1" && env.CI !== "true"
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--no-open") {
      options.openBrowser = false;
      continue;
    }
    if (arg === "--port" || arg === "-p") {
      const value = args[index + 1];
      if (!value) throw new Error(`${arg} requires a port value.`);
      options.port = parsePort(value);
      index += 1;
      continue;
    }
    if (arg === "--hostname" || arg === "-H") {
      const value = args[index + 1];
      if (!value) throw new Error(`${arg} requires a hostname value.`);
      options.hostname = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown serve option: ${arg}`);
  }

  return options;
}

async function waitForServer(
  url: string,
  child: ChildProcess,
  getError?: () => Error | null
): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const spawnError = getError?.();
    if (spawnError) {
      throw spawnError;
    }
    if (child.exitCode != null) {
      throw new Error(`TokenTrace server exited with code ${child.exitCode}`);
    }
    try {
      const response = await fetch(url, { method: "HEAD" });
      if (response.ok) return;
    } catch {
      // Keep polling until the server is ready or the timeout expires.
    }
    await sleep(300);
  }
  throw new Error("Timed out waiting for the TokenTrace server to start.");
}

export function startupProgress(step: string, detail = ""): void {
  console.log(detail ? `TokenTrace: ${step} - ${detail}` : `TokenTrace: ${step}`);
}

export function formatServeError(
  error: unknown,
  options: { hostname?: string; port?: number | null } = {}
): string {
  const message = error instanceof Error ? error.message : "Failed to start TokenTrace.";
  const lines = [`TokenTrace serve failed: ${message}`];
  if (/EADDRINUSE|address already in use|Requested port .* busy|port .*busy/i.test(message)) {
    const port = options.port == null ? "the configured port" : options.port;
    const host = options.hostname ? ` on ${options.hostname}` : "";
    lines.push(`Requested port ${port} is busy${host}.`);
    lines.push("Try: tokentrace serve --port 3211 --no-open");
    lines.push("Or omit --port to let TokenTrace choose an available local port.");
  }
  if (/Timed out waiting/i.test(message)) {
    lines.push("The dashboard process started but did not answer health checks within 30 seconds.");
  }
  return lines.join("\n");
}

export async function resolveServePort(options: ServeOptions): Promise<ResolvedServePort> {
  const bindHost = normalizeBindHostname(options.hostname);
  if (options.port != null) {
    const availablePort = await getPort({ port: options.port, host: bindHost });
    if (availablePort !== options.port) {
      throw new Error(`Requested port ${options.port} is busy on ${bindHost}.`);
    }
    return { port: options.port, fixed: true };
  }

  const port = await getPort({ port: portNumbers(3030, 3999), host: bindHost });
  return { port, fixed: false };
}

export async function serve(context: CliContext, args: readonly string[] = []): Promise<void> {
  const options = parseServeOptions(args);
  if (options.help) {
    console.log(serveHelp());
    return;
  }

  const hostname = options.hostname;
  const bindHost = normalizeBindHostname(hostname);
  let port = options.port;
  let child: ChildProcess | null = null;

  try {
    assertHostnameAllowed(hostname);
    let resolvedPort: ResolvedServePort | null = null;
    if (options.port != null) {
      resolvedPort = await resolveServePort(options);
      port = resolvedPort.port;
    }
    startupProgress("Preparing local database", context.appDataDir());
    await initializeDatabase(context);
    startupProgress("Checking dashboard build", "reused after the first run");
    const dashboardRoot = await ensureDashboardBuild(context);
    resolvedPort ??= await resolveServePort(options);
    port = resolvedPort.port;
    if (!resolvedPort.fixed && port !== 3030) {
      startupProgress("Port selected", `3030 was unavailable, using ${port}`);
    }
    const url = formatServeUrl(bindHost, port);

    startupProgress("Starting dashboard", url);
    console.log("Press Ctrl+C to stop the server.");

    child = spawn(
      process.execPath,
      [context.nextBin(), "start", "--hostname", bindHost, "--port", String(port)],
      {
        cwd: dashboardRoot,
        env: {
          ...context.runtimeEnv(),
          PORT: String(port),
          HOSTNAME: bindHost
        },
        stdio: "inherit"
      }
    );

    let childError: Error | null = null;
    let childExited = false;
    let childExitCode: number | null = null;
    let handleRuntimeExit = false;

    const spawnedChild = child;
    spawnedChild.on("error", (error) => {
      childError = error;
      if (handleRuntimeExit) {
        console.error(formatServeError(error, { hostname: bindHost, port }));
        process.exit(1);
      }
    });
    spawnedChild.on("exit", (code) => {
      childExited = true;
      childExitCode = code;
      if (handleRuntimeExit) {
        process.exit(code ?? 0);
      }
    });

    const stop = () => {
      if (child && !child.killed) child.kill("SIGINT");
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);

    await waitForServer(url, spawnedChild, () => childError);
    handleRuntimeExit = true;
    if (childError) throw childError;
    if (childExited) {
      throw new Error(`TokenTrace server exited with code ${childExitCode ?? 1}`);
    }
    startupProgress("Dashboard ready", url);
    if (options.openBrowser) {
      await open(url).catch(() => {
        console.log(`Open this URL in your browser: ${url}`);
      });
    } else {
      console.log(`Open this URL in your browser: ${url}`);
    }
  } catch (error) {
    console.error(formatServeError(error, { hostname: bindHost, port }));
    if (child && !child.killed) child.kill("SIGINT");
    process.exit(1);
  }
}
