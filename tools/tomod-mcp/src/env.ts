import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Minimal .env loader (no dependency).
 * Priority:
 *   1. TOMOD_ENV_FILE (explicit path)
 *   2. ./.env (process cwd)
 *   3. <package root>/.env
 * Existing process.env keys are never overridden.
 */
export function loadEnvFile(): void {
  const explicit = process.env.TOMOD_ENV_FILE?.trim();
  const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const candidates = explicit
    ? [resolve(explicit)]
    : [resolve(process.cwd(), ".env"), join(packageRoot, ".env")];

  for (const file of candidates) {
    if (!existsSync(file)) {
      if (explicit !== undefined) console.error(`[tomod-mcp] env file not found: ${file}`);
      continue;
    }
    applyEnvFile(file);
    return;
  }
}

function applyEnvFile(file: string): void {
  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch (error) {
    console.error(`[tomod-mcp] failed to read env file ${file}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice("export ".length).trim();

    const index = line.indexOf("=");
    if (index <= 0) continue;

    const key = line.slice(0, index).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = line.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }

    if (process.env[key] === undefined) process.env[key] = value;
  }
}
