// What the plugin registers, read from the shipped files rather than listed by hand, so a
// new hook, subcommand, alias or ingest mode shows up here without anyone editing the suite.

import fs from "node:fs";
import path from "node:path";

import { HOST } from "./host.mjs";
import { PLUGIN_ROOT } from "./sandbox.mjs";

/** Each hook in the host's hooks file as `hook:<Event>:<subcommand>`, with its declared budget. */
export function registeredHooks() {
  const config = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, HOST.hooks.file), "utf8"));
  const hooks = [];
  for (const [event, entries] of Object.entries(config.hooks || {})) {
    for (const entry of entries) {
      for (const hook of HOST.hooks.style === "flat" ? [entry] : entry.hooks || []) {
        const subcommand = /run-plugin\.sh"?\s+([a-z-]+)/.exec(hook.command || "")?.[1];
        hooks.push({
          key: `hook:${event}:${subcommand}`,
          event,
          subcommand,
          matcher: entry.matcher || "",
          async: Boolean(hook.async),
          timeoutMs: (hook.timeout || 60) * 1000
        });
      }
    }
  }
  return hooks;
}

// The engine's hook handlers. A host that registers no hook for one still ships it, and the
// suite reaches it as `engine:<subcommand>`.
const ENGINE_HOOKS = ["session-start", "session-sync-hook", "user-prompt-submit", "post-tool-use", "stop"];

/** The surface keys that run `subcommand`: its registered hooks, or `engine:<subcommand>` when there are none. */
export function hookKeys(subcommand) {
  const keys = registeredHooks().filter((hook) => hook.subcommand === subcommand).map((hook) => hook.key);
  return keys.length || !ENGINE_HOOKS.includes(subcommand) ? keys : [`engine:${subcommand}`];
}

/**
 * The contract a run of `subcommand` is held to: its registered hook's, or a synchronous
 * 60 second hook when the host does not register one (the engine is still shipped and run).
 */
export function hookSpec(subcommand) {
  return registeredHooks().find((hook) => hook.subcommand === subcommand) || { key: null, event: null, subcommand, async: false, timeoutMs: 60000 };
}

/**
 * Every subcommand the dispatcher in scripts/plugin.mjs accepts, plus each ingest mode flag
 * its usage text names. Hook subcommands are left to registeredHooks().
 */
export function registeredCommands() {
  const source = fs.readFileSync(path.join(PLUGIN_ROOT, "scripts", "plugin.mjs"), "utf8");
  const mainBody = source.slice(source.indexOf("async function main()"));
  const cases = [...mainBody.matchAll(/case "([a-z-]+)":/g)].map((match) => match[1]);
  const hookSubcommands = new Set([...registeredHooks().map((hook) => hook.subcommand), ...ENGINE_HOOKS]);

  const deprecatedBlock = /const DEPRECATED_COMMANDS = \{([\s\S]*?)\};/.exec(source)?.[1] || "";
  const deprecated = new Set(
    [...deprecatedBlock.matchAll(/"?([a-z-]+)"?\s*:/g)].map((match) => match[1])
  );

  const commands = [];
  for (const name of cases) {
    if (hookSubcommands.has(name)) {
      continue;
    }
    commands.push({ key: `${deprecated.has(name) ? "alias" : "cmd"}:${name}`, name, deprecated: deprecated.has(name) });
  }

  const usageBlock = /function usage\(\)[\s\S]*?\n\}/.exec(source)?.[0] || "";
  for (const match of usageBlock.matchAll(/plugin\.mjs ingest ((?:\[?--[a-z]+\]?\s*)+)/g)) {
    for (const flag of match[1].matchAll(/--([a-z]+)/g)) {
      if (flag[1] !== "json") {
        commands.push({ key: `cmd:ingest --${flag[1]}`, name: "ingest", flag: flag[1], deprecated: false });
      }
    }
  }

  const seen = new Set();
  return commands.filter((command) => !seen.has(command.key) && seen.add(command.key));
}

/** All keys a suite must cover: hooks, engine hooks the host does not register, canonical commands, ingest modes and aliases. */
export function registeredSurface() {
  const hooks = registeredHooks();
  const unregistered = ENGINE_HOOKS.filter((subcommand) => !hooks.some((hook) => hook.subcommand === subcommand));
  return [...hooks.map((hook) => hook.key), ...unregistered.map((subcommand) => `engine:${subcommand}`), ...registeredCommands().map((command) => command.key)];
}

/**
 * Keys with no scenario and no exclusion. `excluded` maps a key to the reason it is skipped.
 * Also reports exclusions and coverage claims for keys the plugin no longer registers.
 */
export function coverageGaps(coveredKeys, excluded = {}) {
  const registered = registeredSurface();
  const covered = new Set(coveredKeys);
  const registeredSet = new Set(registered);
  return {
    missing: registered.filter((key) => !covered.has(key) && !(key in excluded)),
    stale: [...new Set([...covered, ...Object.keys(excluded)])].filter((key) => !registeredSet.has(key))
  };
}
