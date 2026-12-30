import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CONFIG_SCHEMA,
  DEFAULT_CONFIG,
  DEFAULT_FIELDS,
  VALID_BAR_STYLES,
  applyConfigSetting,
  expandHome as configExpandHome,
  loadConfig,
  writeConfigSetting,
} from "../src/config.js";
import { expandHome, readJsonObject, writeJsonAtomic } from "../src/fs-utils.js";
import {
  applyInitSettings,
  applyUninstallSettings,
  readAgySettings,
  writeJsonAtomic as setupWriteJsonAtomic,
} from "../src/setup.js";
import {
  SOLARIZED_DARK,
  THEMES,
  listThemeNames,
  normalizeThemeName,
  resolveTheme,
} from "../src/theme.js";

function makeTempDir() {
  const base = process.env.TMPDIR || os.tmpdir();
  return fs.mkdtempSync(path.join(base, "agy-deck-schema."));
}

test("fs-utils: expandHome, readJsonObject, and writeJsonAtomic handle all edge cases cleanly", () => {
  // expandHome cross-platform cases
  assert.equal(expandHome("~"), os.homedir());
  assert.equal(expandHome("~/foo/bar"), path.join(os.homedir(), "foo/bar"));
  assert.equal(expandHome("~\\foo\\bar"), path.join(os.homedir(), "foo\\bar"));
  assert.equal(expandHome("/abs/path"), "/abs/path");
  assert.equal(expandHome("relative/path"), "relative/path");
  assert.equal(expandHome("~otheruser/file"), "~otheruser/file");
  assert.equal(expandHome(""), "");
  assert.equal(expandHome(null), null);
  assert.equal(expandHome(undefined), undefined);

  // Backward-compatible re-exports from config.js and setup.js
  assert.equal(configExpandHome, expandHome);
  assert.equal(setupWriteJsonAtomic, writeJsonAtomic);

  const tmpDir = makeTempDir();
  try {
    // Missing file & falsy paths
    assert.deepEqual(readJsonObject(path.join(tmpDir, "missing.json")), {
      exists: false,
      data: {},
      error: null,
    });
    assert.deepEqual(readJsonObject(""), { exists: false, data: {}, error: null });
    assert.deepEqual(readJsonObject(null), { exists: false, data: {}, error: null });

    // Empty & whitespace-only file
    const emptyFile = path.join(tmpDir, "empty.json");
    fs.writeFileSync(emptyFile, "   \n\t  ", "utf8");
    assert.deepEqual(readJsonObject(emptyFile), { exists: true, data: {}, error: null });

    // Valid JSON object
    const validFile = path.join(tmpDir, "valid.json");
    fs.writeFileSync(validFile, JSON.stringify({ theme: "nord", barWidth: 10 }), "utf8");
    assert.deepEqual(readJsonObject(validFile), {
      exists: true,
      data: { theme: "nord", barWidth: 10 },
      error: null,
    });

    // JSON array rejected as non-object
    const arrayFile = path.join(tmpDir, "array.json");
    fs.writeFileSync(arrayFile, "[1, 2, 3]", "utf8");
    const arrRes = readJsonObject(arrayFile);
    assert.equal(arrRes.exists, true);
    assert.equal(arrRes.data, null);
    assert.match(arrRes.error, /Expected a JSON object/);

    // JSON primitive / null rejected as non-object
    const primFile = path.join(tmpDir, "primitive.json");
    fs.writeFileSync(primFile, "null", "utf8");
    const primRes = readJsonObject(primFile);
    assert.equal(primRes.exists, true);
    assert.equal(primRes.data, null);
    assert.match(primRes.error, /Expected a JSON object/);

    // Corrupt JSON returns descriptive error
    const corruptFile = path.join(tmpDir, "corrupt.json");
    fs.writeFileSync(corruptFile, "{ not valid json", "utf8");
    const corruptRes = readJsonObject(corruptFile);
    assert.equal(corruptRes.exists, true);
    assert.equal(corruptRes.data, null);
    assert.match(corruptRes.error, /Failed to parse/);

    // readAgySettings delegates cleanly to readJsonObject
    assert.deepEqual(readAgySettings(validFile), readJsonObject(validFile));
    assert.deepEqual(readAgySettings(corruptFile), readJsonObject(corruptFile));
    assert.deepEqual(readAgySettings(path.join(tmpDir, "nope.json")), {
      exists: false,
      data: {},
      error: null,
    });

    // writeJsonAtomic compact (default) creates nested dirs and leaves zero .tmp files
    const compactDir = path.join(tmpDir, "compact", "nested");
    const compactFile = path.join(compactDir, "data.json");
    writeJsonAtomic(compactFile, { a: 1, b: "two" });
    assert.equal(fs.readFileSync(compactFile, "utf8"), '{"a":1,"b":"two"}');
    assert.deepEqual(fs.readdirSync(compactDir), ["data.json"]);

    // writeJsonAtomic pretty writes 2-space indented JSON + trailing newline and leaves zero .tmp files
    const prettyDir = path.join(tmpDir, "pretty", "nested");
    const prettyFile = path.join(prettyDir, "config.json");
    writeJsonAtomic(prettyFile, { theme: "dracula", barWidth: 10 }, { pretty: true });
    assert.equal(
      fs.readFileSync(prettyFile, "utf8"),
      '{\n  "theme": "dracula",\n  "barWidth": 10\n}\n'
    );
    assert.deepEqual(fs.readdirSync(prettyDir), ["config.json"]);

    // Overwrite existing file cleanly with zero leftover .tmp files
    writeJsonAtomic(prettyFile, { theme: "gruvbox" }, { pretty: true });
    assert.equal(fs.readFileSync(prettyFile, "utf8"), '{\n  "theme": "gruvbox"\n}\n');
    assert.deepEqual(fs.readdirSync(prettyDir), ["config.json"]);

    // setup.js init/uninstall still pretty-print settings.json and leave zero .tmp files
    const settingsDir = path.join(tmpDir, "agy");
    const settingsPath = path.join(settingsDir, "settings.json");
    const initRes = applyInitSettings({ settingsPath, command: "agy-deck", dryRun: false });
    assert.equal(initRes.ok, true);
    const settingsRaw = fs.readFileSync(settingsPath, "utf8");
    assert.ok(settingsRaw.includes('\n  "statusLine": {'));
    assert.ok(settingsRaw.endsWith("\n"));
    assert.deepEqual(fs.readdirSync(settingsDir), ["settings.json"]);

    const unRes = applyUninstallSettings({ settingsPath, dryRun: false });
    assert.equal(unRes.ok, true);
    assert.equal(fs.readFileSync(settingsPath, "utf8"), "{}\n");
    assert.deepEqual(
      fs.readdirSync(settingsDir).sort(),
      ["settings.json", "settings.json.agy-deck.bak"]
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CONFIG_SCHEMA covers all canonical keys and defaults self-validate", () => {
  const expectedKeys = [
    "theme",
    "lang",
    "barStyle",
    "barWidth",
    "colorLevel",
    "ascii",
    "compact",
    "noColor",
    "quotaMode",
    "alwaysShow5hReset",
    "stableHeight",
    "warnPct",
    "critPct",
    "contextWarnPct",
    "contextCritPct",
    "autoCompactRatio",
    "cacheTtlSeconds",
    "cacheTtlMode",
    "hookMode",
  ];

  assert.deepEqual(Object.keys(CONFIG_SCHEMA).sort(), expectedKeys.slice().sort());

  for (const key of expectedKeys) {
    const spec = CONFIG_SCHEMA[key];
    assert.equal(typeof spec.parse, "function", `missing parse on ${key}`);
    assert.equal(typeof spec.formatError, "function", `missing formatError on ${key}`);
    assert.ok(Array.isArray(spec.aliases) && spec.aliases.length > 0, `missing aliases on ${key}`);
    assert.equal(typeof spec.env, "string", `missing env var on ${key}`);
    assert.equal(
      spec.parse(DEFAULT_CONFIG[key]),
      DEFAULT_CONFIG[key],
      `DEFAULT_CONFIG.${key} must self-validate`
    );
  }
});

test("CONFIG_SCHEMA parity: valid and invalid values behave identically across file, env, and applyConfigSetting", () => {
  const cases = [
    {
      key: "theme",
      alias: "theme",
      valid: [
        ["dracula", "dracula"],
        ["onedark", "one-dark"],
        ["tokyonight", "tokyo-night"],
        ["solarized", "solarized-dark"],
        ["gruvbox-dark", "gruvbox"],
        ["catppuccin-mocha", "catppuccin"],
        ["  NORD  ", "nord"],
      ],
      invalid: ["unknown-theme", "solarized-neon", "   ", 123, false],
    },
    {
      key: "lang",
      alias: "language",
      valid: [
        ["en", "en"],
        ["EN", "en"],
        [" zh ", "zh"],
      ],
      invalid: ["fr", "ja", "english", 1, true],
    },
    {
      key: "barStyle",
      alias: "bar-style",
      valid: VALID_BAR_STYLES.map((s) => [s.toUpperCase(), s]),
      invalid: ["striped", "rainbow", "", 42, true],
    },
    {
      key: "barWidth",
      alias: "bar-width",
      valid: [
        ["3", 3],
        ["20", 20],
        [" 12 ", 12],
        [10, 10],
      ],
      invalid: ["2", "21", "0", "-5", "8.5", 8.5, "10px", "abc", true, null],
    },
    {
      key: "colorLevel",
      alias: "color-level",
      valid: [
        ["auto", "auto"],
        ["truecolor", "truecolor"],
        ["24bit", "truecolor"],
        ["256", "256"],
        ["ansi256", "256"],
        [256, "256"],
        ["none", "none"],
        ["off", "none"],
      ],
      invalid: ["16color", "128", 128, true, false],
    },
    {
      key: "ascii",
      alias: "ascii",
      valid: [
        [true, true],
        [false, false],
        ["true", true],
        ["false", false],
        ["1", true],
        ["0", false],
        ["yes", true],
        ["no", false],
        ["ON", true],
        ["OFF", false],
      ],
      invalid: ["maybe", "2", 1, 0, ""],
    },
    {
      key: "compact",
      alias: "compact",
      valid: [
        [true, true],
        ["1", true],
        ["off", false],
      ],
      invalid: ["super", "2", 1],
    },
    {
      key: "noColor",
      alias: "no-color",
      valid: [
        [true, true],
        ["yes", true],
        ["0", false],
      ],
      invalid: ["always", "2", 0],
    },
    {
      key: "quotaMode",
      alias: "quota-mode",
      valid: [
        ["dynamic", "dynamic"],
        ["ACTIVE", "active"],
        [" all ", "all"],
      ],
      invalid: ["none", "both", 123, true],
    },
    {
      key: "alwaysShow5hReset",
      alias: "always-show-5h-reset",
      valid: [
        [true, true],
        ["true", true],
        ["0", false],
      ],
      invalid: ["sometimes", 1],
    },
    {
      key: "stableHeight",
      alias: "stable-height",
      valid: [
        [false, false],
        ["0", false],
        ["yes", true],
      ],
      invalid: ["auto", 2],
    },
    {
      key: "warnPct",
      alias: "warn-pct",
      valid: [
        ["1", 1],
        ["99", 99],
        ["62.5", 62.5],
        [80, 80],
      ],
      invalid: ["0", "0.5", "99.5", "100", "75px", "0x10", "NaN", "Infinity", true],
    },
    {
      key: "critPct",
      alias: "crit-pct",
      valid: [
        ["1", 1],
        ["100", 100],
        ["95.5", 95.5],
      ],
      invalid: ["0", "100.1", "120", "90%", true],
    },
    {
      key: "contextWarnPct",
      alias: "context-warn-pct",
      valid: [
        ["1", 1],
        ["99", 99],
        ["70.5", 70.5],
      ],
      invalid: ["0", "100", "-10", "abc", false],
    },
    {
      key: "contextCritPct",
      alias: "context-crit-pct",
      valid: [
        ["1", 1],
        ["100", 100],
        ["88.5", 88.5],
      ],
      invalid: ["0", "101", "90px", true],
    },
    {
      key: "autoCompactRatio",
      alias: "auto-compact-ratio",
      valid: [
        ["0.3", 0.3],
        ["0.99", 0.99],
        ["0.75", 0.75],
        [0.8, 0.8],
      ],
      invalid: ["0.29", "1", "1.0", "0", "-0.5", "0.8x", "NaN", true],
    },
    {
      key: "cacheTtlSeconds",
      alias: "cache-ttl-seconds",
      valid: [
        ["30", 30],
        ["86400", 86400],
        ["3600", 3600],
        [600, 600],
      ],
      invalid: ["29", "86401", "300.5", 300.5, "300s", "abc", true],
    },
    {
      key: "cacheTtlMode",
      alias: "cache-ttl-mode",
      valid: [
        ["clock", "clock"],
        ["COUNTDOWN", "countdown"],
        [" clock ", "clock"],
      ],
      invalid: ["relative", "timer", 1, false],
    },
    {
      key: "hookMode",
      alias: "hook-mode",
      valid: [
        ["auto", "auto"],
        ["INLINE", "inline"],
        [" inject ", "inject"],
        ["passthrough", "passthrough"],
      ],
      invalid: ["terminate", "error", "off", 1, false],
    },
  ];

  // Ensure our parity suite covers every single key in CONFIG_SCHEMA
  assert.deepEqual(
    cases.map((c) => c.key).sort(),
    Object.keys(CONFIG_SCHEMA).sort()
  );

  const tmpDir = makeTempDir();
  try {
    const cfgFile = path.join(tmpDir, "config.json");

    for (const tc of cases) {
      const spec = CONFIG_SCHEMA[tc.key];

      for (const [raw, expected] of tc.valid) {
        // 1. File loading via loadConfig
        fs.writeFileSync(cfgFile, JSON.stringify({ [tc.key]: raw }), "utf8");
        const fromFile = loadConfig({ configPath: cfgFile, env: {} });
        assert.equal(
          fromFile[tc.key],
          expected,
          `loadConfig(file) failed for ${tc.key}=${JSON.stringify(raw)}`
        );

        // 2. Env loading via loadConfig (when input is representable as string env var)
        if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") {
          const fromEnv = loadConfig({
            configPath: path.join(tmpDir, "missing.json"),
            env: { [spec.env]: String(raw) },
          });
          assert.equal(
            fromEnv[tc.key],
            expected,
            `loadConfig(env ${spec.env}) failed for ${tc.key}=${JSON.stringify(raw)}`
          );
        }

        // 3. applyConfigSetting with alias AND canonical key
        const setAlias = applyConfigSetting({}, tc.alias, raw);
        assert.equal(
          setAlias.ok,
          true,
          `applyConfigSetting(${tc.alias}, ${JSON.stringify(raw)}) should succeed: ${setAlias.error}`
        );
        assert.equal(setAlias.keyPath, tc.key);
        assert.equal(setAlias.value, expected);
        assert.equal(setAlias.config[tc.key], expected);

        const setCanon = applyConfigSetting({}, tc.key, raw);
        assert.equal(setCanon.ok, true);
        assert.equal(setCanon.value, expected);
      }

      for (const bad of tc.invalid) {
        // 1. File loading ignores invalid value and falls back to default
        fs.writeFileSync(cfgFile, JSON.stringify({ [tc.key]: bad }), "utf8");
        const fromFile = loadConfig({ configPath: cfgFile, env: {} });
        assert.equal(
          fromFile[tc.key],
          DEFAULT_CONFIG[tc.key],
          `loadConfig(file) must reject invalid ${tc.key}=${JSON.stringify(bad)}`
        );

        // 2. Env loading ignores invalid value and falls back to default
        if (typeof bad === "string") {
          const fromEnv = loadConfig({
            configPath: path.join(tmpDir, "missing.json"),
            env: { [spec.env]: bad },
          });
          assert.equal(
            fromEnv[tc.key],
            DEFAULT_CONFIG[tc.key],
            `loadConfig(env ${spec.env}) must reject invalid ${tc.key}=${JSON.stringify(bad)}`
          );
        }

        // 3. applyConfigSetting rejects with descriptive error
        const setBad = applyConfigSetting({}, tc.alias, bad);
        assert.equal(
          setBad.ok,
          false,
          `applyConfigSetting(${tc.alias}, ${JSON.stringify(bad)}) must reject`
        );
        assert.equal(typeof setBad.error, "string");
        assert.ok(setBad.error.length > 0);
      }
    }

    // fields.* parity (valid toggles, aliases, invalid values, unset, prototype safety)
    fs.writeFileSync(
      cfgFile,
      JSON.stringify({
        fields: {
          workspace: true,
          cacheHit: "false",
          cost: "invalid-bool",
          tps: 123,
        },
      }),
      "utf8"
    );
    const fieldCfg = loadConfig({ configPath: cfgFile, env: {} });
    assert.equal(fieldCfg.fields.workspace, true);
    assert.equal(fieldCfg.fields.cacheHit, false);
    assert.equal(fieldCfg.fields.cost, DEFAULT_FIELDS.cost);
    assert.equal(fieldCfg.fields.tps, DEFAULT_FIELDS.tps);

    assert.equal(applyConfigSetting({}, "fields.workspace", "yes").value, true);
    assert.equal(applyConfigSetting({}, "fields.cache-hit", "0").value, false);
    assert.equal(applyConfigSetting({}, "fields.compact", "false").keyPath, "fields.compactRemaining");
    assert.equal(applyConfigSetting({}, "compact", "true").keyPath, "compact");
    assert.equal(applyConfigSetting({}, "fields.cost", "invalid-bool").ok, false);
    assert.equal(applyConfigSetting({}, "fields.tps", 123).ok, false);
    assert.equal(applyConfigSetting({}, "fields.nonexistent", "true").ok, false);
    assert.equal(applyConfigSetting({}, "toString", "true").ok, false);
    assert.equal(applyConfigSetting({}, "constructor", "true").ok, false);
    assert.equal(applyConfigSetting({}, "fields.toString", "true").ok, false);

    // NO_COLOR vs AGY_DECK_NO_COLOR / legacy AGY_SOLBAR_NO_COLOR precedence preserved
    const missing = path.join(tmpDir, "missing.json");
    assert.equal(loadConfig({ configPath: missing, env: { NO_COLOR: "1" } }).noColor, true);
    assert.equal(
      loadConfig({ configPath: missing, env: { NO_COLOR: "1", AGY_DECK_NO_COLOR: "0" } }).noColor,
      false
    );
    assert.equal(
      loadConfig({ configPath: missing, env: { NO_COLOR: "1", AGY_SOLBAR_NO_COLOR: "0" } }).noColor,
      false
    );
    assert.equal(
      loadConfig({ configPath: missing, env: { NO_COLOR: "1", AGY_DECK_NO_COLOR: "invalid" } }).noColor,
      true
    );

    // Backward compatibility: AGY_SOLBAR_* env vars and legacy ~/.config/agy-solbar/config.json fallback,
    // while AGY_DECK_* and agy-deck/config.json always take precedence.
    const xdgDir = path.join(tmpDir, "xdg-compat");
    const legacyCfgPath = path.join(xdgDir, "agy-solbar", "config.json");
    fs.mkdirSync(path.dirname(legacyCfgPath), { recursive: true });
    fs.writeFileSync(legacyCfgPath, JSON.stringify({ theme: "nord", barWidth: 12 }), "utf8");

    const fromLegacy = loadConfig({ env: { XDG_CONFIG_HOME: xdgDir } });
    assert.equal(fromLegacy.configLoaded, true);
    assert.equal(fromLegacy.theme, "nord");
    assert.equal(fromLegacy.barWidth, 12);

    const envFallback = loadConfig({
      configPath: missing,
      env: { AGY_SOLBAR_THEME: "dracula", AGY_SOLBAR_LANG: "en" },
    });
    assert.equal(envFallback.theme, "dracula");
    assert.equal(envFallback.lang, "en");

    const envPrecedence = loadConfig({
      configPath: missing,
      env: { AGY_SOLBAR_THEME: "dracula", AGY_DECK_THEME: "gruvbox" },
    });
    assert.equal(envPrecedence.theme, "gruvbox");

    // writeConfigSetting seeds from legacy agy-solbar/config.json and writes to agy-deck/config.json
    const migrated = writeConfigSetting({
      env: { XDG_CONFIG_HOME: xdgDir },
      key: "lang",
      value: "en",
    });
    assert.equal(migrated.ok, true);
    assert.equal(migrated.configPath, path.join(xdgDir, "agy-deck", "config.json"));
    const afterMigrate = loadConfig({ env: { XDG_CONFIG_HOME: xdgDir } });
    assert.equal(afterMigrate.theme, "nord");
    assert.equal(afterMigrate.barWidth, 12);
    assert.equal(afterMigrate.lang, "en");

    // writeConfigSetting round-trip for float/int/enum/bool/theme alias + zero .tmp files
    const rtDir = path.join(tmpDir, "roundtrip");
    const rtCfg = path.join(rtDir, "config.json");
    assert.equal(writeConfigSetting({ configPath: rtCfg, key: "theme", value: "tokyonight" }).ok, true);
    assert.equal(
      writeConfigSetting({ configPath: rtCfg, key: "auto-compact-ratio", value: "0.75" }).ok,
      true
    );
    assert.equal(writeConfigSetting({ configPath: rtCfg, key: "warn-pct", value: "68.5" }).ok, true);
    assert.equal(
      writeConfigSetting({ configPath: rtCfg, key: "cache-ttl-seconds", value: "900" }).ok,
      true
    );
    assert.equal(writeConfigSetting({ configPath: rtCfg, key: "style", value: "capsule" }).ok, true);
    assert.deepEqual(fs.readdirSync(rtDir), ["config.json"]);

    const reloaded = loadConfig({ configPath: rtCfg, env: {} });
    assert.equal(reloaded.theme, "tokyo-night");
    assert.equal(reloaded.autoCompactRatio, 0.75);
    assert.equal(reloaded.warnPct, 68.5);
    assert.equal(reloaded.cacheTtlSeconds, 900);
    assert.equal(reloaded.barStyle, "capsule");

    // Non-object JSON array config file fails open in loadConfig and refuses overwrite in writeConfigSetting
    const arrCfg = path.join(tmpDir, "arr-config.json");
    fs.writeFileSync(arrCfg, '["not", "an", "object"]', "utf8");
    const arrLoaded = loadConfig({ configPath: arrCfg, env: {} });
    assert.equal(arrLoaded.configLoaded, false);
    assert.equal(arrLoaded.theme, DEFAULT_CONFIG.theme);
    const arrWrite = writeConfigSetting({ configPath: arrCfg, key: "theme", value: "nord" });
    assert.equal(arrWrite.ok, false);
    assert.equal(fs.readFileSync(arrCfg, "utf8"), '["not", "an", "object"]');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("themes: all 9 themes have consistent keys, no dead paceNeedle/paceOverNeedle fields, and valid hex colors", () => {
  const names = listThemeNames();
  assert.deepEqual(names, [
    "solarized-dark",
    "solarized-light",
    "nord",
    "catppuccin",
    "tokyo-night",
    "dracula",
    "gruvbox",
    "one-dark",
    "mono",
  ]);

  const expectedKeys = Object.keys(SOLARIZED_DARK).sort();
  assert.equal("paceNeedle" in SOLARIZED_DARK, false);
  assert.equal("paceOverNeedle" in SOLARIZED_DARK, false);
  assert.equal("barTrackBg" in SOLARIZED_DARK, true);

  const requiredColorKeys = expectedKeys.filter((k) => k !== "name");
  assert.ok(requiredColorKeys.includes("barTrackBg"));
  assert.ok(requiredColorKeys.includes("paceTrack"));
  assert.ok(requiredColorKeys.includes("ok"));
  assert.ok(requiredColorKeys.includes("warn"));
  assert.ok(requiredColorKeys.includes("crit"));

  for (const name of names) {
    const theme = THEMES[name];
    assert.equal(theme.name, name);
    assert.equal("paceNeedle" in theme, false, `${name} must not define dead key paceNeedle`);
    assert.equal("paceOverNeedle" in theme, false, `${name} must not define dead key paceOverNeedle`);
    assert.deepEqual(
      Object.keys(theme).sort(),
      expectedKeys,
      `${name} keys must match SOLARIZED_DARK exactly`
    );

    if (name === "mono") {
      for (const colorKey of requiredColorKeys) {
        assert.equal(theme[colorKey], null, `mono.${colorKey} must be null`);
      }
    } else {
      for (const colorKey of requiredColorKeys) {
        assert.match(
          String(theme[colorKey]),
          /^#[0-9a-fA-F]{6}$/,
          `${name}.${colorKey} must be a valid #RRGGBB hex color`
        );
      }
    }
  }

  // normalizeThemeName aliases & resolveTheme behavior
  assert.equal(normalizeThemeName("solarized"), "solarized-dark");
  assert.equal(normalizeThemeName("tokyonight"), "tokyo-night");
  assert.equal(normalizeThemeName("onedark"), "one-dark");
  assert.equal(normalizeThemeName("gruvbox-dark"), "gruvbox");
  assert.equal(normalizeThemeName("catppuccin-mocha"), "catppuccin");
  assert.equal(normalizeThemeName("invalid"), null);

  assert.equal(resolveTheme("invalid").name, "solarized-dark");
  assert.equal(resolveTheme("dracula", null, true).name, "mono");

  // Overrides merge valid keys and ignore removed dead keys
  const overridden = resolveTheme("dracula", {
    ok: "#112233",
    paceNeedle: "#ffffff",
    paceOverNeedle: "#ff0000",
    barTrackBg: "#334455",
  });
  assert.equal(overridden.ok, "#112233");
  assert.equal(overridden.barTrackBg, "#334455");
  assert.equal("paceNeedle" in overridden, false);
  assert.equal("paceOverNeedle" in overridden, false);

  // Prototype-key safety in normalizeThemeName and resolveTheme
  assert.equal(normalizeThemeName("__proto__"), null);
  assert.equal(normalizeThemeName("toString"), null);
  assert.equal(normalizeThemeName("constructor"), null);
  assert.equal(normalizeThemeName("hasOwnProperty"), null);

  const maliciousOverrides = JSON.parse(
    '{"__proto__":null,"toString":"#ff0000","constructor":"#00ff00","name":"#112233","ok":"#445566"}'
  );
  const safeTheme = resolveTheme("dracula", maliciousOverrides);
  assert.equal(safeTheme.name, "dracula");
  assert.equal(safeTheme.ok, "#445566");
  assert.equal(Object.getPrototypeOf(safeTheme), Object.prototype);
  assert.equal(typeof safeTheme.toString, "function");
  assert.equal(safeTheme.constructor, Object);
});
