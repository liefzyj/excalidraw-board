#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PROJECT_SUBDIR = ".excalidraw";
const MAX_PROJECTS = 30;

function expandHome(p) {
  if (!p || typeof p !== "string") return "";
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

function normalizeDir(p) {
  if (!p || typeof p !== "string") return null;
  const trimmed = p.trim();
  if (!trimmed) return null;
  const resolved = path.resolve(expandHome(trimmed));
  if (resolved === "/" || resolved === path.resolve(os.homedir())) return null;
  try {
    if (!fs.statSync(resolved).isDirectory()) return null;
  } catch {
    return null;
  }
  return resolved;
}

function readStdin() {
  try {
    return fs.readFileSync(0, "utf-8");
  } catch {
    return "";
  }
}

function readGlobalBoardsDir(dataDir) {
  const defaultGlobal = path.join(os.homedir(), "Documents", "Excalidraw");
  const settingsPath = path.join(dataDir, "settings.json");
  try {
    if (fs.existsSync(settingsPath)) {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
      if (typeof parsed?.globalBoardsDir === "string" && parsed.globalBoardsDir.trim()) {
        return path.resolve(expandHome(parsed.globalBoardsDir.trim()));
      }
    }
  } catch {}
  return path.resolve(defaultGlobal);
}

function main() {
  try {
    const raw = readStdin().trim();
    if (!raw) return;

    const payload = JSON.parse(raw);
    const rawPaths = Array.isArray(payload?.workspacePaths)
      ? payload.workspacePaths
      : [];
    if (rawPaths.length === 0) return;

    const dataDir =
      process.env.PLUGIN_DATA ||
      process.env.EXCALIDRAW_BOARD_DATA_DIR ||
      path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "excalidraw-board");

    const globalBoardsDir = readGlobalBoardsDir(dataDir);
    const validWorkspaces = [];
    const seen = new Set();
    for (const candidate of rawPaths) {
      const ws = normalizeDir(candidate);
      if (!ws || ws === globalBoardsDir || seen.has(ws)) continue;
      seen.add(ws);
      validWorkspaces.push(ws);
    }
    if (validWorkspaces.length === 0) return;

    const projectsFile = path.join(dataDir, "projects.json");
    let existing = [];
    if (fs.existsSync(projectsFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(projectsFile, "utf-8"));
        if (Array.isArray(parsed?.projects)) {
          existing = parsed.projects.filter(
            (p) => p && typeof p.workspace_dir === "string" && fs.existsSync(p.workspace_dir)
          );
        }
      } catch {}
    }

    // Fast path: if the leading entries already match the current workspacePaths in order, skip disk write.
    const alreadyTop =
      existing.length >= validWorkspaces.length &&
      validWorkspaces.every((ws, i) => path.resolve(existing[i].workspace_dir) === ws);
    if (alreadyTop) return;

    const now = new Date().toISOString();
    const existingLabelByWs = new Map(
      existing.map((p) => [path.resolve(p.workspace_dir), p.label])
    );
    const incomingSet = new Set(validWorkspaces);
    const incomingEntries = validWorkspaces.map((ws) => ({
      workspace_dir: ws,
      scope_dir: path.join(ws, PROJECT_SUBDIR),
      label: existingLabelByWs.get(ws) || path.basename(ws) || ws,
      updated_at: now,
    }));
    const rest = existing.filter((p) => !incomingSet.has(path.resolve(p.workspace_dir)));
    const next = [...incomingEntries, ...rest].slice(0, MAX_PROJECTS);

    fs.mkdirSync(dataDir, { recursive: true });
    const tmpFile = `${projectsFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify({ projects: next }, null, 2), "utf-8");
    fs.renameSync(tmpFile, projectsFile);
  } catch {
    // Never fail or block the agent loop
  } finally {
    process.stdout.write("{}\n");
  }
}

main();
