#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Strict architectural layering for src/*.js (higher layers may only statically
 * import lower layers: layer(target) < layer(source), guaranteeing a cycle-free DAG).
 *
 *   L0  Pure primitives & static fixtures (zero local src/ deps)
 *   L1  Core services (config, state, transcript, setup)
 *   L2  Domain engines & renderers (quota, render, stats-core, stats-render)
 *   L3  Pipelines & TUI (parse-core, stats-tui)
 *   L4  Adapters & compatibility barrels (live, parse, stats)
 *   L5  CLI & hook entrypoints (commands, hook, index)
 */
export const MODULE_LAYERS = Object.freeze({
  "ansi.js": 0,
  "format.js": 0,
  "fs-utils.js": 0,
  "pricing.js": 0,
  "theme.js": 0,
  "demo.js": 0,
  "stats-args.js": 0,
  "config.js": 1,
  "state.js": 1,
  "transcript.js": 1,
  "setup.js": 1,
  "quota.js": 2,
  "render.js": 2,
  "stats-core.js": 2,
  "stats-render.js": 2,
  "parse-core.js": 3,
  "stats-tui.js": 3,
  "live.js": 4,
  "parse.js": 4,
  "stats.js": 4,
  "commands.js": 5,
  "hook.js": 5,
  "index.js": 5,
});

const COLD_HOTPATH_MODULES = new Set([
  "commands.js",
  "hook.js",
  "setup.js",
  "live.js",
  "demo.js",
  "parse.js",
  "stats.js",
  "stats-args.js",
  "stats-core.js",
  "stats-render.js",
  "stats-tui.js",
]);

const HOOK_ALLOWED_STATIC_LOCAL = new Set(["stats-args.js"]);

const VALID_HOOK_EVENTS = new Set([
  "PreInvocation",
  "PostInvocation",
  "PreToolUse",
  "PostToolUse",
  "SessionStart",
  "Stop",
]);

const REQUIRED_PACK_FILES = [
  "bin/statusline.sh",
  "src/",
  "rules/",
  "skills/",
  "assets/logo.svg",
  "hooks.json",
  "plugin.json",
  "README.md",
  "README.zh-CN.md",
  "CHANGELOG.md",
  "LICENSE",
];

function listJsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".js"))
    .sort()
    .map((f) => path.join(dir, f));
}

function stripCommentsAndStrings(src, { keepStrings = false } = {}) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    // Line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      continue;
    }
    // String or template literal
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      let lit = ch;
      i++;
      while (i < n) {
        const c = src[i];
        lit += c;
        if (c === "\\" && i + 1 < n) {
          lit += src[i + 1];
          i += 2;
          continue;
        }
        i++;
        if (c === quote) break;
      }
      out += keepStrings ? lit : lit.replace(/[^\n]/g, " ");
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function extractImportSpecifiers(src) {
  const noComments = stripCommentsAndStrings(src, { keepStrings: true });
  const staticSpecifiers = [];
  const dynamicSpecifiers = [];

  const staticRe =
    /(?:^|\n)[ \t]*(?:import|export)\s+(?:[\s\S]*?\bfrom\s+)?["']([^"']+)["'][ \t]*;?/g;
  for (const m of noComments.matchAll(staticRe)) {
    staticSpecifiers.push(m[1]);
  }

  const dynamicRe = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of noComments.matchAll(dynamicRe)) {
    dynamicSpecifiers.push(m[1]);
  }

  return { staticSpecifiers, dynamicSpecifiers };
}

function checkTextHygiene(filePath, relPath, errors, { checkTabIndent = false } = {}) {
  const raw = fs.readFileSync(filePath, "utf8");
  if (raw.startsWith("\uFEFF")) {
    errors.push(`[hygiene] ${relPath}: contains UTF-8 BOM`);
  }
  if (raw.includes("\r")) {
    errors.push(`[hygiene] ${relPath}: contains CRLF line endings (use LF)`);
  }
  if (raw.length > 0 && !raw.endsWith("\n")) {
    errors.push(`[hygiene] ${relPath}: missing trailing newline`);
  }
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/[ \t]+$/.test(line)) {
      errors.push(`[hygiene] ${relPath}:${i + 1}: trailing whitespace`);
      break;
    }
    if (checkTabIndent && /^\t/.test(line)) {
      errors.push(`[hygiene] ${relPath}:${i + 1}: tab indentation (use 2 spaces)`);
      break;
    }
  }
}

export function runAllChecks({ rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..") } = {}) {
  const errors = [];
  const stats = { jsFiles: 0, textFiles: 0, srcModules: 0 };

  const srcDir = path.join(rootDir, "src");
  const testsDir = path.join(rootDir, "tests");
  const scriptsDir = path.join(rootDir, "scripts");

  const srcFiles = listJsFiles(srcDir);
  const testFiles = listJsFiles(testsDir);
  const scriptFiles = listJsFiles(scriptsDir);
  const allJsFiles = [...srcFiles, ...testFiles, ...scriptFiles];
  stats.jsFiles = allJsFiles.length;
  stats.srcModules = srcFiles.length;

  // 1. Manifest & zero-dependency checks
  const pkgPath = path.join(rootDir, "package.json");
  const pluginPath = path.join(rootDir, "plugin.json");
  let pkg = null;
  let plugin = null;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  } catch (err) {
    errors.push(`[manifest] package.json invalid JSON: ${err.message}`);
  }
  try {
    plugin = JSON.parse(fs.readFileSync(pluginPath, "utf8"));
  } catch (err) {
    errors.push(`[manifest] plugin.json invalid JSON: ${err.message}`);
  }
  if (pkg && plugin) {
    if (pkg.version !== plugin.version) {
      errors.push(
        `[manifest] version mismatch: package.json (${pkg.version}) !== plugin.json (${plugin.version})`
      );
    }
    if (pkg.type !== "module") {
      errors.push(`[manifest] package.json must set "type": "module"`);
    }
    for (const depField of ["dependencies", "optionalDependencies"]) {
      const deps = pkg[depField];
      if (deps && typeof deps === "object" && Object.keys(deps).length > 0) {
        errors.push(
          `[zero-deps] package.json must have zero runtime ${depField} (found: ${Object.keys(deps).join(", ")})`
        );
      }
    }
    const files = Array.isArray(pkg.files) ? pkg.files : [];
    for (const req of REQUIRED_PACK_FILES) {
      if (!files.includes(req)) {
        errors.push(`[manifest] package.json "files" missing required entry "${req}"`);
      }
    }
    if (typeof plugin.logo === "string" && plugin.logo.trim()) {
      const logoFull = path.resolve(rootDir, plugin.logo);
      if (!fs.existsSync(logoFull)) {
        errors.push(`[manifest] plugin.json logo file does not exist: "${plugin.logo}"`);
      }
    }
  }

  // Strict Antigravity plugin hygiene: root AGENTS.md / GEMINI.md trigger strict validation warnings
  for (const forbiddenRootRule of ["AGENTS.md", "GEMINI.md"]) {
    if (fs.existsSync(path.join(rootDir, forbiddenRootRule))) {
      errors.push(
        `[plugin] root ${forbiddenRootRule} triggers "agy plugin validate --strict" warning (keep repo guidelines in .agents/rules/ and plugin rules in rules/AGENTS.md)`
      );
    }
  }

  // Validate hooks.json structure, event names, and local script targets if present
  const hooksPath = path.join(rootDir, "hooks.json");
  if (fs.existsSync(hooksPath)) {
    try {
      const parsedHooks = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
      if (!parsedHooks || typeof parsedHooks !== "object" || Array.isArray(parsedHooks)) {
        errors.push(`[manifest] hooks.json must be a JSON object`);
      } else {
        for (const [groupName, events] of Object.entries(parsedHooks)) {
          if (!events || typeof events !== "object" || Array.isArray(events)) {
            errors.push(`[manifest] hooks.json group "${groupName}" must be an object`);
            continue;
          }
          for (const [eventName, handlers] of Object.entries(events)) {
            if (!VALID_HOOK_EVENTS.has(eventName)) {
              errors.push(
                `[manifest] hooks.json unknown event "${eventName}" in "${groupName}"`
              );
            }
            if (!Array.isArray(handlers)) {
              errors.push(`[manifest] hooks.json "${groupName}.${eventName}" must be an array`);
              continue;
            }
            for (const handler of handlers) {
              if (typeof handler?.command !== "string") continue;
              const match = handler.command.match(/(?:^|\s)(\.\/[^\s"']+\.(?:js|mjs|cjs|sh))/);
              if (match) {
                const targetScript = path.resolve(rootDir, match[1]);
                if (!fs.existsSync(targetScript)) {
                  errors.push(
                    `[manifest] hooks.json command script missing: "${match[1]}"`
                  );
                }
              }
            }
          }
        }
      }
    } catch (err) {
      errors.push(`[manifest] hooks.json invalid JSON: ${err.message}`);
    }
  }

  // 2. File hygiene (LF, UTF-8 no BOM, trailing newline, no trailing whitespace, 2-space indent)
  const extraFiles = [
    ["bin/statusline.sh", false],
    ["package.json", true],
    ["plugin.json", true],
    ["hooks.json", true],
    [".editorconfig", false],
    [".gitattributes", false],
    [".agents/rules/dev-guidelines.md", false],
    ["CONTRIBUTING.md", false],
    ["README.md", false],
    ["README.zh-CN.md", false],
    ["CHANGELOG.md", false],
    ["rules/AGENTS.md", false],
    ["skills/agy-deck/SKILL.md", false],
    ["skills/stats/SKILL.md", false],
    [".github/workflows/ci.yml", true],
    [".github/workflows/release.yml", true],
  ];

  for (const filePath of allJsFiles) {
    const relPath = path.relative(rootDir, filePath).replace(/\\/g, "/");
    checkTextHygiene(filePath, relPath, errors, { checkTabIndent: true });
    stats.textFiles++;
  }
  for (const [rel, checkTabs] of extraFiles) {
    const full = path.join(rootDir, rel);
    if (fs.existsSync(full)) {
      checkTextHygiene(full, rel, errors, { checkTabIndent: checkTabs });
      stats.textFiles++;
    }
  }

  // 3. Shebang contract checks
  const indexPath = path.join(srcDir, "index.js");
  if (fs.existsSync(indexPath)) {
    const firstLine = fs.readFileSync(indexPath, "utf8").split("\n")[0];
    if (firstLine !== "#!/usr/bin/env node") {
      errors.push(`[shebang] src/index.js must start with "#!/usr/bin/env node"`);
    }
  }
  const shLauncher = path.join(rootDir, "bin/statusline.sh");
  if (fs.existsSync(shLauncher)) {
    const firstLine = fs.readFileSync(shLauncher, "utf8").split("\n")[0];
    if (firstLine !== "#!/bin/sh" && firstLine !== "#!/usr/bin/env sh") {
      errors.push(`[shebang] bin/statusline.sh must start with POSIX "#!/bin/sh" or "#!/usr/bin/env sh"`);
    }
  }

  // 4. Node syntax check (node --check) & ESM/code-hygiene checks across all JS files
  const srcStaticGraph = new Map();
  const srcFullGraph = new Map();
  const srcStaticExternal = new Map();

  for (const filePath of allJsFiles) {
    const relPath = path.relative(rootDir, filePath).replace(/\\/g, "/");
    try {
      execFileSync(process.execPath, ["--check", filePath], {
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      const stderr = String(err.stderr || err.message || "").trim();
      errors.push(`[syntax] ${relPath}: ${stderr}`);
    }

    const raw = fs.readFileSync(filePath, "utf8");
    const { staticSpecifiers, dynamicSpecifiers } = extractImportSpecifiers(raw);
    const allSpecifiers = [...staticSpecifiers, ...dynamicSpecifiers];

    for (const spec of allSpecifiers) {
      if (spec.startsWith("node:")) continue;
      if (spec.startsWith(".")) {
        if (!spec.endsWith(".js")) {
          errors.push(`[esm] ${relPath}: relative import "${spec}" must include explicit ".js" extension`);
        } else {
          const target = path.resolve(path.dirname(filePath), spec);
          if (!fs.existsSync(target)) {
            errors.push(`[esm] ${relPath}: broken relative import "${spec}"`);
          }
        }
      } else {
        errors.push(
          `[imports] ${relPath}: non-relative import "${spec}" must use "node:" protocol (zero external deps)`
        );
      }
    }

    const codeOnly = stripCommentsAndStrings(raw, { keepStrings: false });
    if (relPath.startsWith("src/")) {
      if (/\bmodule\.exports\b|\brequire\s*\(/.test(codeOnly)) {
        errors.push(`[esm] ${relPath}: CommonJS require/module.exports is forbidden in ESM src/`);
      }
      if (/\bhasOwnProperty\b/.test(codeOnly)) {
        errors.push(`[safety] ${relPath}: use Object.hasOwn() instead of hasOwnProperty`);
      }

      const base = path.basename(filePath);
      const localStatic = [];
      const localAll = [];
      const builtinStatic = [];
      for (const spec of staticSpecifiers) {
        if (spec.startsWith("./")) {
          localStatic.push(spec.slice(2));
          localAll.push(spec.slice(2));
        } else if (spec.startsWith("node:")) {
          builtinStatic.push(spec);
        }
      }
      for (const spec of dynamicSpecifiers) {
        if (spec.startsWith("./")) {
          localAll.push(spec.slice(2));
        }
      }
      srcStaticGraph.set(base, localStatic);
      srcFullGraph.set(base, localAll);
      srcStaticExternal.set(base, builtinStatic);
    }
  }

  // 5. Architecture Layering DAG & Cycle Check for src/
  const actualSrcNames = new Set(srcFiles.map((f) => path.basename(f)));
  for (const name of actualSrcNames) {
    if (!Object.hasOwn(MODULE_LAYERS, name)) {
      errors.push(
        `[layers] src/${name} is not registered in MODULE_LAYERS (update scripts/check.js and AGENTS.md)`
      );
    }
  }
  for (const name of Object.keys(MODULE_LAYERS)) {
    if (!actualSrcNames.has(name)) {
      errors.push(`[layers] MODULE_LAYERS lists missing file src/${name}`);
    }
  }

  for (const [mod, deps] of srcStaticGraph.entries()) {
    if (!Object.hasOwn(MODULE_LAYERS, mod)) continue;
    const srcLayer = MODULE_LAYERS[mod];
    for (const dep of deps) {
      if (!Object.hasOwn(MODULE_LAYERS, dep)) continue;
      const depLayer = MODULE_LAYERS[dep];
      if (depLayer >= srcLayer) {
        errors.push(
          `[layers] src/${mod} (L${srcLayer}) must not statically import src/${dep} (L${depLayer}) — only downward L<${srcLayer} allowed`
        );
      }
    }
  }

  // Defense-in-depth cycle detection over full graph (static + dynamic)
  const color = new Map(); // 0=unvisited, 1=visiting, 2=done
  const dfs = (node, trail) => {
    color.set(node, 1);
    for (const dep of srcFullGraph.get(node) || []) {
      const state = color.get(dep) || 0;
      if (state === 1) {
        const cycle = [...trail.slice(trail.indexOf(dep)), dep].join(" -> ");
        errors.push(`[cycle] circular dependency detected in src/: ${cycle}`);
      } else if (state === 0) {
        dfs(dep, [...trail, dep]);
      }
    }
    color.set(node, 2);
  };
  for (const mod of srcFullGraph.keys()) {
    if ((color.get(mod) || 0) === 0) {
      dfs(mod, [mod]);
    }
  }

  // 6. Stdin Hot-Path Isolation Check (transitive static reachability from src/index.js)
  if (srcStaticGraph.has("index.js")) {
    const visited = new Set();
    const stack = ["index.js"];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (visited.has(cur)) continue;
      visited.add(cur);

      for (const builtin of srcStaticExternal.get(cur) || []) {
        if (builtin.includes("readline")) {
          errors.push(
            `[hot-path] src/index.js transitively loads "${builtin}" via src/${cur}`
          );
        }
      }
      for (const dep of srcStaticGraph.get(cur) || []) {
        if (COLD_HOTPATH_MODULES.has(dep)) {
          errors.push(
            `[hot-path] src/index.js transitively statically imports cold module src/${dep} via src/${cur}`
          );
        }
        if (!visited.has(dep)) stack.push(dep);
      }
    }
  }

  // src/hook.js runs on every model invocation: keep static local imports strictly limited to pure L0 stats-args.js
  if (srcStaticGraph.has("hook.js")) {
    for (const dep of srcStaticGraph.get("hook.js") || []) {
      if (!HOOK_ALLOWED_STATIC_LOCAL.has(dep)) {
        errors.push(
          `[hot-path] src/hook.js must not statically import src/${dep} (use dynamic import so non-slash turns exit fast)`
        );
      }
    }
  }

  // src/commands.js must keep setup.js & readline lazy-loaded
  if (srcStaticGraph.has("commands.js")) {
    if ((srcStaticGraph.get("commands.js") || []).includes("setup.js")) {
      errors.push(`[hot-path] src/commands.js must dynamically import ./setup.js (not statically)`);
    }
    for (const builtin of srcStaticExternal.get("commands.js") || []) {
      if (builtin.includes("readline")) {
        errors.push(`[hot-path] src/commands.js must not statically import "${builtin}"`);
      }
    }
  }

  return { ok: errors.length === 0, errors, stats };
}

function isMainEntry(metaUrl) {
  if (!process.argv[1]) return false;
  const norm = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  const selfPath = fileURLToPath(metaUrl);
  const argvPath = path.resolve(process.argv[1]);
  if (norm(argvPath) === norm(selfPath)) return true;
  try {
    return norm(fs.realpathSync(argvPath)) === norm(fs.realpathSync(selfPath));
  } catch {
    return false;
  }
}

if (isMainEntry(import.meta.url)) {
  const result = runAllChecks();
  if (!result.ok) {
    process.stderr.write(`agy-deck check failed (${result.errors.length} issue${result.errors.length === 1 ? "" : "s"}):\n`);
    for (const err of result.errors) {
      process.stderr.write(`  - ${err}\n`);
    }
    process.exitCode = 1;
  } else {
    process.stdout.write(
      `agy-deck check passed (${result.stats.srcModules} src modules, ${result.stats.jsFiles} JS files, ${result.stats.textFiles} files verified)\n`
    );
  }
}
