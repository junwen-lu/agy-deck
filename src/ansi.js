const ESC = "\x1b[";
export const RESET = `${ESC}0m`;

const ANSI_RE = /\x1b\[[0-9;]*m/g;

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

const TRUECOLOR_TERM_PROGRAMS = new Set([
  "iterm.app",
  "wezterm",
  "ghostty",
  "vscode",
  "hyper",
  "warpterminal",
  "tabby",
  "alacritty",
  "kitty",
  "rio",
  "contour",
]);

function parseHex(hex) {
  const clean = hex.replace(/^#/, "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [r, g, b];
}

/**
 * Convert an RGB color (0-255 per channel) to the nearest ANSI 256-color index
 * across the 6x6x6 color cube (16..231) and 24-step grayscale ramp (232..255).
 */
export function rgbToAnsi256(r, g, b) {
  const nearestCubeIdx = (v) => {
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < CUBE_LEVELS.length; i++) {
      const d = Math.abs(v - CUBE_LEVELS[i]);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  };

  const ri = nearestCubeIdx(r);
  const gi = nearestCubeIdx(g);
  const bi = nearestCubeIdx(b);
  const cr = CUBE_LEVELS[ri];
  const cg = CUBE_LEVELS[gi];
  const cb = CUBE_LEVELS[bi];
  const cubeIdx = 16 + 36 * ri + 6 * gi + bi;
  const cubeDist = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;

  const avg = (r + g + b) / 3;
  const grayStep = Math.max(0, Math.min(23, Math.round((avg - 8) / 10)));
  const gv = 8 + grayStep * 10;
  const grayIdx = 232 + grayStep;
  const grayDist = (r - gv) ** 2 + (g - gv) ** 2 + (b - gv) ** 2;

  return grayDist < cubeDist ? grayIdx : cubeIdx;
}

export function normalizeColorLevel(value) {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (v === "truecolor" || v === "24bit" || v === "24-bit" || v === "rgb") return "truecolor";
  if (v === "256" || v === "ansi256" || v === "8bit" || v === "8-bit") return "256";
  if (v === "none" || v === "off" || v === "0" || v === "false") return "none";
  if (v === "auto") return "auto";
  return null;
}

/**
 * Detect terminal color capability from environment variables.
 * Automatically downgrades to 256-color in terminals without 24-bit support
 * (such as macOS Terminal.app or xterm-256color without COLORTERM=truecolor).
 */
export function detectColorLevel(env = process.env) {
  const e = env && typeof env === "object" ? env : {};
  const rawNoColor = e.AGY_DECK_NO_COLOR !== undefined ? e.AGY_DECK_NO_COLOR : e.AGY_SOLBAR_NO_COLOR;
  const noColorEnv = typeof rawNoColor === "string"
    ? rawNoColor.trim().toLowerCase()
    : "";
  if (
    (e.NO_COLOR !== undefined && e.NO_COLOR !== "") ||
    noColorEnv === "1" ||
    noColorEnv === "true" ||
    noColorEnv === "yes" ||
    noColorEnv === "on"
  ) {
    return "none";
  }

  const explicit = normalizeColorLevel(
    e.AGY_DECK_COLOR_LEVEL !== undefined ? e.AGY_DECK_COLOR_LEVEL : e.AGY_SOLBAR_COLOR_LEVEL
  );
  if (explicit && explicit !== "auto") return explicit;

  const term = String(e.TERM || "").trim().toLowerCase();
  const colorterm = String(e.COLORTERM || "").trim().toLowerCase();
  if (colorterm.includes("truecolor") || colorterm.includes("24bit")) {
    return "truecolor";
  }

  const termProgram = String(e.TERM_PROGRAM || "").trim().toLowerCase();
  if (termProgram === "apple_terminal") {
    return "256";
  }

  if (
    TRUECOLOR_TERM_PROGRAMS.has(termProgram) ||
    Boolean(e.WT_SESSION) ||
    Boolean(e.KITTY_WINDOW_ID) ||
    Boolean(e.GHOSTTY_RESOURCES_DIR) ||
    Boolean(e.WEZTERM_EXECUTABLE) ||
    Boolean(e.ITERM_SESSION_ID) ||
    term.includes("direct") ||
    term.includes("kitty") ||
    term.includes("ghostty") ||
    term.includes("wezterm") ||
    term.includes("alacritty")
  ) {
    return "truecolor";
  }

  if (term.includes("256color")) {
    return "256";
  }

  if (term === "dumb") {
    return "none";
  }

  return "truecolor";
}

/**
 * Resolve effective color level from merged config, resolved theme, and env.
 */
export function resolveColorLevel(config = {}, theme = null, env = process.env) {
  if (config?.noColor || theme?.name === "mono") return "none";
  const explicit = normalizeColorLevel(config?.colorLevel);
  if (explicit && explicit !== "auto") return explicit;
  return detectColorLevel(env);
}

function colorCode(hex, isBg, colorLevel) {
  const [r, g, b] = parseHex(hex);
  const prefix = isBg ? "48" : "38";
  if (colorLevel === "256") {
    return `${prefix};5;${rgbToAnsi256(r, g, b)}`;
  }
  return `${prefix};2;${r};${g};${b}`;
}

export function fg(hex, text, colorLevel = "truecolor") {
  if (!hex || colorLevel === "none") return text;
  return `${ESC}${colorCode(hex, false, colorLevel)}m${text}${RESET}`;
}

export function bg(hex, text, colorLevel = "truecolor") {
  if (!hex || colorLevel === "none") return text;
  return `${ESC}${colorCode(hex, true, colorLevel)}m${text}${RESET}`;
}

export function bold(text) {
  return `${ESC}1m${text}${RESET}`;
}

export function dim(text) {
  return `${ESC}2m${text}${RESET}`;
}

export function style(
  text,
  { color, background, isBold = false, isDim = false, colorLevel = "truecolor" } = {}
) {
  if (!text) return "";
  if (colorLevel === "none") return text;
  const codes = [];
  if (isBold) codes.push("1");
  if (isDim) codes.push("2");
  if (color) {
    codes.push(colorCode(color, false, colorLevel));
  }
  if (background) {
    codes.push(colorCode(background, true, colorLevel));
  }
  if (codes.length === 0) return text;
  return `${ESC}${codes.join(";")}m${text}${RESET}`;
}

export function stripAnsi(str) {
  return String(str).replace(ANSI_RE, "");
}

function isZeroWidthCodePoint(cp) {
  return (
    cp === 0xfe0f ||
    cp === 0x200d ||
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  );
}

function isWideCodePoint(cp) {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0x3247 && cp !== 0x303f) ||
      (cp >= 0x3250 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0xa4c6) ||
      (cp >= 0xa960 && cp <= 0xa97c) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6b) ||
      (cp >= 0xff01 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faf8) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  );
}

export function visibleWidth(str) {
  const s = String(str);
  const len = s.length;
  let width = 0;

  for (let i = 0; i < len; ) {
    const code = s.charCodeAt(i);

    // Skip ANSI CSI escape sequences (\x1b[...m) inline without intermediate string allocation
    if (code === 0x1b && i + 1 < len && s.charCodeAt(i + 1) === 0x5b) {
      let j = i + 2;
      while (j < len) {
        const c = s.charCodeAt(j);
        if ((c >= 0x30 && c <= 0x39) || c === 0x3b) {
          j += 1;
          continue;
        }
        if (c === 0x6d) {
          i = j + 1;
          break;
        }
        break;
      }
      if (j < len && s.charCodeAt(j) === 0x6d) continue;
    }

    // Fast path for printable ASCII
    if (code >= 0x20 && code <= 0x7e) {
      width += 1;
      i += 1;
      continue;
    }

    const cp = s.codePointAt(i);
    i += cp > 0xffff ? 2 : 1;
    if (isZeroWidthCodePoint(cp)) continue;
    width += isWideCodePoint(cp) ? 2 : 1;
  }
  return width;
}
