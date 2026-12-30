import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Expand a leading `~`, `~/`, or `~\` to the current user's home directory.
 */
export function expandHome(filePath) {
  if (typeof filePath !== "string" || !filePath) return filePath;
  if (filePath === "~") return os.homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

/**
 * Read and parse a JSON object file cleanly without throwing.
 * Returns { exists, data, error } where data is {} when missing or empty,
 * and null with a descriptive error string when malformed or non-object.
 */
export function readJsonObject(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { exists: false, data: {}, error: null };
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const trimmed = raw.trim();
    if (!trimmed) {
      return { exists: true, data: {}, error: null };
    }
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        exists: true,
        data: null,
        error: `Expected a JSON object in ${filePath}`,
      };
    }
    return { exists: true, data: parsed, error: null };
  } catch (err) {
    return {
      exists: true,
      data: null,
      error: `Failed to parse ${filePath}: ${err.message}`,
    };
  }
}

/**
 * Atomically write a JSON value to disk using a unique sibling temp file and rename,
 * with Windows concurrent-lock fallback and guaranteed temp cleanup.
 */
export function writeJsonAtomic(filePath, data, { pretty = false } = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const serialized = pretty ? `${JSON.stringify(data, null, 2)}\n` : JSON.stringify(data);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, serialized, "utf8");
    try {
      fs.renameSync(tmpPath, filePath);
    } catch (renameErr) {
      if (process.platform === "win32") {
        fs.writeFileSync(filePath, serialized, "utf8");
      } else {
        throw renameErr;
      }
    }
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore best-effort cleanup failure
    }
  }
}
