// Native messaging host for AutoGroup Tabs. Lets the extension ask a CLI you
// are already signed in to (Claude Code or Codex) to classify tabs, so the
// classification runs on that subscription instead of an API key.
//
// The browser starts this process per connection (via the launcher that
// install.mjs writes) and talks over stdin/stdout: each message is JSON
// prefixed with its byte length as a 32-bit little-endian integer.
import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

// Each CLI runs as a plain one-shot completion: no tools, no MCP servers,
// hooks, or saved sessions. Tab titles are untrusted, so the model must not be
// able to act on them.
const CLIS = {
  claude: (model) => ({
    args: [
      "-p", "--output-format", "json", "--model", model || "haiku",
      "--tools", "", "--restricted", "--strict-mcp-config",
      "--no-session-persistence", "--disable-slash-commands"
    ],
    systemArgs: (system) => ["--system-prompt", system],
    parse(stdout) {
      const result = JSON.parse(stdout);
      if (result.is_error) {
        throw new Error(result.result || "Claude Code returned an error.");
      }
      return result.result;
    }
  }),
  codex: (model) => ({
    args: [
      "exec", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules",
      "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "unified_exec",
      "-c", 'web_search="disabled"', "-c", 'model_reasoning_effort="low"', "--color", "never",
      ...(model ? ["-m", model] : []), "-"
    ],
    systemArgs: null, // no system prompt flag; prepended to the prompt instead
    parse: (stdout) => stdout.trim()
  })
};

let pending = Buffer.alloc(0);
const children = new Set();

process.stdin.on("data", (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 4) {
    const length = pending.readUInt32LE(0);
    if (pending.length < 4 + length) break;
    const body = pending.subarray(4, 4 + length).toString("utf8");
    pending = pending.subarray(4 + length);
    handle(body).then(send, (err) => send({ ok: false, error: err?.message || String(err) }));
  }
});

// The extension closed the port: stop any CLI still running.
process.stdin.on("end", () => {
  children.forEach((child) => child.kill());
  process.exit(0);
});

function send(message) {
  const json = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length);
  process.stdout.write(Buffer.concat([header, json]));
}

async function handle(body) {
  const message = JSON.parse(body);

  if (message.type === "status") {
    const clis = Object.fromEntries(Object.keys(CLIS).map((name) => [name, Boolean(findOnPath(name))]));
    return { ok: true, clis };
  }

  if (message.type !== "complete" || !Object.hasOwn(CLIS, message.cli)) {
    throw new Error("Unknown request.");
  }
  const model = typeof message.model === "string" ? message.model.trim() : "";
  if (model && (!/^[\w.:/@-]+$/.test(model) || model.startsWith("-"))) {
    throw new Error(`"${model}" doesn't look like a model name.`);
  }
  const bin = findOnPath(message.cli);
  if (!bin) {
    throw new Error(`"${message.cli}" isn't on the PATH the helper was installed with. Install it, then run the setup command again.`);
  }

  const cli = CLIS[message.cli](model);
  const system = String(message.system || "");
  const prompt = String(message.prompt || "");
  const args = cli.systemArgs && system ? [...cli.args, ...cli.systemArgs(system)] : cli.args;
  const input = cli.systemArgs ? prompt : `${system}\n\n${prompt}`;

  const { code, stdout, stderr } = await run(bin, args, input, message.timeoutMs);
  try {
    const content = cli.parse(stdout);
    if (code === 0) {
      return { ok: true, content };
    }
  } catch (err) {
    // A readable CLI error (e.g. "not logged in") beats stderr noise.
    if (code === 0 || !(err instanceof SyntaxError)) throw err;
  }
  throw new Error(lastLine(stderr) || lastLine(stdout) || `${message.cli} exited with code ${code}.`);
}

function run(bin, args, input, timeoutMs = 85000) {
  return new Promise((resolve, reject) => {
    // An empty temp dir as cwd keeps project instructions (CLAUDE.md,
    // AGENTS.md) out of the request.
    const child = spawn(bin, args, { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"] });
    children.add(child);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("error", (err) => {
      clearTimeout(timer);
      children.delete(child);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      children.delete(child);
      if (timedOut) {
        reject(new Error("The CLI took too long to answer."));
      } else {
        resolve({ code, stdout, stderr });
      }
    });
    child.stdin.end(input);
  });
}

function findOnPath(name) {
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // not here
    }
  }
  return null;
}

function lastLine(text) {
  return text.trim().split("\n").filter(Boolean).pop()?.slice(0, 300) || "";
}
