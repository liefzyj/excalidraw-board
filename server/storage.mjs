import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_CHECKPOINTS = 10;
const MAX_PROJECTS = 20;
const PROJECT_SUBDIR = ".excalidraw";

function expandHome(p) {
  if (!p || typeof p !== "string") return p;
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function safeFileStem(name) {
  let cleaned = String(name || "")
    .trim()
    .replace(/\.excalidraw$/i, "")
    .replace(/[\/\\:*?"<>|\x00-\x1f]/g, "-")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .replace(/\s+/g, " ")
    .replace(/-{2,}/g, "-")
    .trim();
  if (cleaned.length > 120) {
    cleaned = cleaned.slice(0, 120).trim();
  }
  return cleaned || "untitled";
}

export function isPathInScope(filePath, scopeDir) {
  if (!filePath || !scopeDir) return false;
  return path.resolve(path.dirname(filePath)) === path.resolve(scopeDir);
}

export function createStorage({
  dataDir,
  cliSmartDiffOverride = "",
  cliGlobalBoardsDirOverride = "",
}) {
  const DATA_DIR = path.resolve(expandHome(dataDir));
  const STATE_DIR = path.join(DATA_DIR, "state");
  const ACTIVE_FILE = path.join(DATA_DIR, "active.json");
  const PROJECTS_FILE = path.join(DATA_DIR, "projects.json");
  const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
  const ANTIGRAVITY_PROJECTS_DIR = path.join(
    os.homedir(),
    ".gemini",
    "config",
    "projects"
  );
  const DEFAULT_GLOBAL_BOARDS_DIR = path.join(
    os.homedir(),
    "Documents",
    "Excalidraw"
  );

  fs.mkdirSync(STATE_DIR, { recursive: true });

  function ensureDefaultSettingsFile() {
    if (fs.existsSync(SETTINGS_FILE)) return;
    try {
      fs.writeFileSync(
        SETTINGS_FILE,
        JSON.stringify(
          {
            smartDiff: true,
            globalBoardsDir: DEFAULT_GLOBAL_BOARDS_DIR,
            promptScopeOnManualOpen: true,
            projectRoots: [],
          },
          null,
          2
        ) + "\n",
        "utf-8"
      );
    } catch {}
  }

  ensureDefaultSettingsFile();

  /**
   * Hot-read runtime settings from `<DATA_DIR>/settings.json` on each call so
   * `smartDiff`, `globalBoardsDir`, `promptScopeOnManualOpen`, and `projectRoots`
   * take effect immediately without restart.
   */
  function readSettings() {
    let smartDiff = true;
    let globalBoardsDir = DEFAULT_GLOBAL_BOARDS_DIR;
    let promptScopeOnManualOpen = true;
    let projectRoots = [];

    if (fs.existsSync(SETTINGS_FILE)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
        if (typeof parsed?.smartDiff === "boolean") {
          smartDiff = parsed.smartDiff;
        }
        if (
          typeof parsed?.globalBoardsDir === "string" &&
          parsed.globalBoardsDir.trim()
        ) {
          globalBoardsDir = path.resolve(expandHome(parsed.globalBoardsDir.trim()));
        }
        if (typeof parsed?.promptScopeOnManualOpen === "boolean") {
          promptScopeOnManualOpen = parsed.promptScopeOnManualOpen;
        }
        if (Array.isArray(parsed?.projectRoots)) {
          projectRoots = parsed.projectRoots
            .filter((r) => typeof r === "string" && r.trim())
            .map((r) => path.resolve(expandHome(r.trim())));
        }
      } catch {}
    }

    if (cliSmartDiffOverride === "0" || cliSmartDiffOverride === "false") {
      smartDiff = false;
    } else if (cliSmartDiffOverride === "1" || cliSmartDiffOverride === "true") {
      smartDiff = true;
    }

    if (cliGlobalBoardsDirOverride && cliGlobalBoardsDirOverride.trim()) {
      globalBoardsDir = path.resolve(expandHome(cliGlobalBoardsDirOverride.trim()));
    }

    return { smartDiff, globalBoardsDir, promptScopeOnManualOpen, projectRoots };
  }

  function statePathForFile(filePath) {
    const canonical = path.resolve(filePath);
    const hash = crypto
      .createHash("sha256")
      .update(canonical)
      .digest("hex")
      .slice(0, 16);
    return path.join(STATE_DIR, `${hash}.json`);
  }

  function readFileState(filePath) {
    const p = statePathForFile(filePath);
    if (!fs.existsSync(p)) {
      return {
        file_path: path.resolve(filePath),
        revision: 0,
        checkpoints: [],
      };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(p, "utf-8"));
      return {
        file_path: path.resolve(filePath),
        revision: Number(parsed?.revision) || 0,
        checkpoints: Array.isArray(parsed?.checkpoints) ? parsed.checkpoints : [],
      };
    } catch {
      return {
        file_path: path.resolve(filePath),
        revision: 0,
        checkpoints: [],
      };
    }
  }

  function writeFileState(filePath, state) {
    const canonical = path.resolve(filePath);
    const p = statePathForFile(canonical);
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.writeFileSync(
        p,
        JSON.stringify(
          {
            file_path: canonical,
            revision: Number(state.revision) || 0,
            checkpoints: Array.isArray(state.checkpoints)
              ? state.checkpoints.slice(-MAX_CHECKPOINTS)
              : [],
          },
          null,
          2
        ),
        "utf-8"
      );
    } catch {}
  }

  function migrateFileState(oldFilePath, newFilePath) {
    const oldCanon = path.resolve(oldFilePath);
    const newCanon = path.resolve(newFilePath);
    if (oldCanon === newCanon) return readFileState(newCanon);
    const oldState = readFileState(oldCanon);
    const oldStatePath = statePathForFile(oldCanon);
    writeFileState(newCanon, oldState);
    try {
      if (fs.existsSync(oldStatePath)) {
        fs.unlinkSync(oldStatePath);
      }
    } catch {}
    return readFileState(newCanon);
  }

  function readCheckpoints(filePath) {
    return readFileState(filePath).checkpoints;
  }

  function recordCheckpoint(filePath, revision, elements) {
    const state = readFileState(filePath);
    const entry = {
      revision: Number(revision) || 0,
      saved_at: new Date().toISOString(),
      elements: (elements || []).filter((el) => el && !el.isDeleted),
    };
    const filtered = state.checkpoints.filter(
      (cp) => cp.revision !== entry.revision
    );
    filtered.push(entry);
    const trimmed = filtered.slice(-MAX_CHECKPOINTS);
    writeFileState(filePath, { ...state, checkpoints: trimmed });
    return trimmed;
  }

  function normalizeWorkspaceDir(workspaceDir) {
    if (!workspaceDir || typeof workspaceDir !== "string") return null;
    const trimmed = workspaceDir.trim();
    if (!trimmed) return null;
    return path.resolve(expandHome(trimmed));
  }

  function resolveScopeDir(workspaceDir, settings = readSettings()) {
    const ws = normalizeWorkspaceDir(workspaceDir);
    if (ws) {
      return path.join(ws, PROJECT_SUBDIR);
    }
    return settings.globalBoardsDir;
  }

  function readProjects() {
    if (!fs.existsSync(PROJECTS_FILE)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(PROJECTS_FILE, "utf-8"));
      const list = Array.isArray(parsed?.projects) ? parsed.projects : [];
      return list.filter(
        (p) =>
          p &&
          typeof p.workspace_dir === "string" &&
          fs.existsSync(p.workspace_dir)
      );
    } catch {
      return [];
    }
  }

  function extractFolderPath(candidate) {
    if (!candidate || typeof candidate !== "string") return null;
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    try {
      const rawPath = trimmed.startsWith("file://")
        ? fileURLToPath(trimmed)
        : expandHome(trimmed);
      const resolved = path.resolve(rawPath);
      if (resolved === "/" || resolved === path.resolve(os.homedir())) return null;
      if (!fs.statSync(resolved).isDirectory()) return null;
      return resolved;
    } catch {
      return null;
    }
  }

  function readAntigravityProjects() {
    if (!fs.existsSync(ANTIGRAVITY_PROJECTS_DIR)) return [];
    let files = [];
    try {
      files = fs
        .readdirSync(ANTIGRAVITY_PROJECTS_DIR, { withFileTypes: true })
        .filter((ent) => ent.isFile() && ent.name.endsWith(".json"))
        .map((ent) => {
          const full = path.join(ANTIGRAVITY_PROJECTS_DIR, ent.name);
          let mtimeMs = 0;
          try {
            mtimeMs = fs.statSync(full).mtimeMs;
          } catch {}
          return { full, mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
    } catch {
      return [];
    }

    const result = [];
    const seen = new Set();
    for (const f of files) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(f.full, "utf-8"));
      } catch {
        continue;
      }
      const resources = Array.isArray(parsed?.projectResources?.resources)
        ? parsed.projectResources.resources
        : [];
      const folders = [];
      for (const r of resources) {
        if (!r || typeof r !== "object") continue;
        const uriOrPath =
          r.gitFolder?.folderUri ||
          r.localFolder?.folderUri ||
          r.folder?.folderUri ||
          r.folderUri ||
          r.localFolder?.path ||
          r.path;
        const resolved = extractFolderPath(uriOrPath);
        if (resolved && !folders.includes(resolved)) {
          folders.push(resolved);
        }
      }
      if (folders.length === 0) continue;

      const projName =
        typeof parsed?.name === "string" ? parsed.name.trim() : "";
      for (const ws of folders) {
        if (seen.has(ws)) continue;
        seen.add(ws);
        const baseName = path.basename(ws) || ws;
        const label =
          projName && folders.length === 1
            ? projName
            : projName
            ? `${projName} (${baseName})`
            : baseName;
        result.push({
          workspace_dir: ws,
          scope_dir: path.join(ws, PROJECT_SUBDIR),
          label,
        });
      }
    }
    return result;
  }

  function registerProject(workspaceDir) {
    const ws = normalizeWorkspaceDir(workspaceDir);
    if (!ws) return null;
    const scopeDir = path.join(ws, PROJECT_SUBDIR);
    const agyMatch = readAntigravityProjects().find(
      (p) => path.resolve(p.workspace_dir) === ws
    );
    const label = agyMatch?.label || path.basename(ws) || ws;
    const entry = {
      workspace_dir: ws,
      scope_dir: scopeDir,
      label,
      updated_at: new Date().toISOString(),
    };
    const existing = readProjects().filter((p) => p.workspace_dir !== ws);
    const next = [entry, ...existing].slice(0, MAX_PROJECTS);
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(
        PROJECTS_FILE,
        JSON.stringify({ projects: next }, null, 2),
        "utf-8"
      );
    } catch {}
    return entry;
  }

  function listScopes(settings = readSettings(), extraWorkspaceDirs = []) {
    const globalCanon = path.resolve(settings.globalBoardsDir);
    const globalScope = {
      scope_dir: globalCanon,
      workspace_dir: null,
      label: "Global (Excalidraw)",
      is_global: true,
    };
    const seen = new Set([globalCanon]);
    const items = [];
    const agyProjects = readAntigravityProjects();
    const agyLabelByWs = new Map(
      agyProjects.map((p) => [path.resolve(p.workspace_dir), p.label])
    );

    const addWorkspace = (wsDir, labelOverride) => {
      const ws = normalizeWorkspaceDir(wsDir);
      if (!ws) return;
      try {
        if (!fs.statSync(ws).isDirectory()) return;
      } catch {
        return;
      }
      const scopeDir = path.join(ws, PROJECT_SUBDIR);
      if (seen.has(scopeDir) || path.resolve(ws) === globalCanon) return;
      seen.add(scopeDir);
      items.push({
        scope_dir: scopeDir,
        workspace_dir: ws,
        label: labelOverride || agyLabelByWs.get(ws) || path.basename(ws) || ws,
        is_global: false,
      });
    };

    for (const extra of extraWorkspaceDirs || []) {
      addWorkspace(extra);
    }
    for (const p of readProjects()) {
      const ws = normalizeWorkspaceDir(p.workspace_dir);
      addWorkspace(p.workspace_dir, (ws && agyLabelByWs.get(ws)) || p.label);
    }
    for (const p of agyProjects) {
      addWorkspace(p.workspace_dir, p.label);
    }
    for (const root of settings.projectRoots || []) {
      try {
        if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) continue;
        for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
          if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
          addWorkspace(path.join(root, ent.name));
        }
      } catch {}
    }

    return [globalScope, ...items];
  }

  function validateWorkspaceDir(workspaceDir) {
    const ws = normalizeWorkspaceDir(workspaceDir);
    if (!ws) {
      return { ok: false, error: "Please enter a valid project folder path" };
    }
    try {
      const stat = fs.statSync(ws);
      if (!stat.isDirectory()) {
        return { ok: false, error: `Path is not a directory: ${ws}` };
      }
      return { ok: true, workspace_dir: ws, scope_dir: path.join(ws, PROJECT_SUBDIR) };
    } catch {
      return { ok: false, error: `Directory does not exist: ${ws}` };
    }
  }

  function describeScope(scopeDir, settings = readSettings()) {
    const resolved = path.resolve(scopeDir || settings.globalBoardsDir);
    if (resolved === path.resolve(settings.globalBoardsDir)) {
      return {
        scope_dir: resolved,
        workspace_dir: null,
        label: "Global (Excalidraw)",
        is_global: true,
      };
    }
    const agyFound = readAntigravityProjects().find(
      (p) => path.resolve(p.scope_dir) === resolved
    );
    if (agyFound) {
      return {
        scope_dir: resolved,
        workspace_dir: agyFound.workspace_dir,
        label: agyFound.label,
        is_global: false,
      };
    }
    const projects = readProjects();
    const found = projects.find((p) => path.resolve(p.scope_dir) === resolved);
    if (found) {
      return {
        scope_dir: resolved,
        workspace_dir: found.workspace_dir,
        label: found.label || path.basename(found.workspace_dir),
        is_global: false,
      };
    }
    if (path.basename(resolved) === PROJECT_SUBDIR) {
      const ws = path.dirname(resolved);
      return {
        scope_dir: resolved,
        workspace_dir: ws,
        label: path.basename(ws) || ws,
        is_global: false,
      };
    }
    return {
      scope_dir: resolved,
      workspace_dir: null,
      label: path.basename(resolved) || resolved,
      is_global: false,
    };
  }

  function getActiveState(settings = readSettings()) {
    if (fs.existsSync(ACTIVE_FILE)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(ACTIVE_FILE, "utf-8"));
        if (parsed && typeof parsed.scope_dir === "string" && parsed.scope_dir.trim()) {
          const scopeDir = path.resolve(expandHome(parsed.scope_dir));
          const workspaceDir = normalizeWorkspaceDir(parsed.workspace_dir);
          const boardId =
            typeof parsed.board_id === "string" && parsed.board_id.trim()
              ? safeFileStem(parsed.board_id)
              : null;
          const filePath =
            typeof parsed.file_path === "string" && parsed.file_path.trim()
              ? path.resolve(expandHome(parsed.file_path))
              : boardId
              ? boardFilePathInScope(scopeDir, boardId)
              : null;
          return {
            scope_dir: scopeDir,
            workspace_dir: workspaceDir,
            board_id: boardId,
            file_path: filePath,
          };
        }
      } catch {}
    }

    const fallbackScope = settings.globalBoardsDir;
    const boards = listBoardsInScope(fallbackScope);
    if (boards.length > 0) {
      return {
        scope_dir: fallbackScope,
        workspace_dir: null,
        board_id: boards[0].board_id,
        file_path: boards[0].file_path,
      };
    }
    return {
      scope_dir: fallbackScope,
      workspace_dir: null,
      board_id: null,
      file_path: null,
    };
  }

  function setActiveState({ scope_dir, workspace_dir, board_id, file_path }) {
    const settings = readSettings();
    const resolvedScope = path.resolve(
      expandHome(scope_dir || settings.globalBoardsDir)
    );
    const resolvedWs = normalizeWorkspaceDir(workspace_dir);
    if (resolvedWs) {
      registerProject(resolvedWs);
    }
    const payload = {
      scope_dir: resolvedScope,
      workspace_dir: resolvedWs,
      board_id: board_id ? safeFileStem(board_id) : null,
      file_path: file_path ? path.resolve(expandHome(file_path)) : null,
      updated_at: new Date().toISOString(),
    };
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(ACTIVE_FILE, JSON.stringify(payload, null, 2), "utf-8");
    } catch {}
    return payload;
  }

  function boardFilePathInScope(scopeDir, boardName) {
    const resolvedScope = path.resolve(scopeDir);
    const stem = safeFileStem(boardName);
    const candidate = path.resolve(resolvedScope, `${stem}.excalidraw`);
    if (path.dirname(candidate) !== resolvedScope) {
      throw new Error(`Invalid board name outside scope: ${boardName}`);
    }
    return candidate;
  }

  function allocateUniqueFilePath(scopeDir, desiredTitle, excludeFilePath = null) {
    const resolvedScope = path.resolve(scopeDir);
    const excludeCanon = excludeFilePath ? path.resolve(excludeFilePath) : null;
    const base = safeFileStem(desiredTitle);
    let candidate = boardFilePathInScope(resolvedScope, base);
    if (
      !fs.existsSync(candidate) ||
      (excludeCanon && candidate === excludeCanon)
    ) {
      return candidate;
    }
    let suffix = 2;
    while (true) {
      candidate = boardFilePathInScope(resolvedScope, `${base}-${suffix}`);
      if (
        !fs.existsSync(candidate) ||
        (excludeCanon && candidate === excludeCanon)
      ) {
        return candidate;
      }
      suffix += 1;
    }
  }

  function readBoardFile(filePath) {
    const canonical = path.resolve(expandHome(filePath));
    const stem = path.basename(canonical, path.extname(canonical)) || "untitled";
    const state = readFileState(canonical);

    let scene = {
      type: "excalidraw",
      version: 2,
      source: "antigravity-excalidraw-board",
      elements: [],
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    };
    let updatedAt = null;
    let exists = false;

    if (fs.existsSync(canonical)) {
      exists = true;
      try {
        const stat = fs.statSync(canonical);
        updatedAt = stat.mtime.toISOString();
      } catch {}
      try {
        const parsed = JSON.parse(fs.readFileSync(canonical, "utf-8"));
        if (parsed && Array.isArray(parsed.elements)) {
          scene = { ...scene, ...parsed };
        }
      } catch {}
    }

    const activeElements = (scene.elements || []).filter(
      (el) => el && !el.isDeleted
    );
    return {
      board_id: stem,
      title: stem,
      revision: state.revision,
      updated_at: updatedAt,
      file_path: canonical,
      scope_dir: path.dirname(canonical),
      exists,
      elements: activeElements,
      appState: scene.appState || { viewBackgroundColor: "#ffffff" },
    };
  }

  function writeBoardFile(filePath, { elements, appState }) {
    const canonical = path.resolve(expandHome(filePath));
    const current = readBoardFile(canonical);
    const state = readFileState(canonical);
    const activeElements = (elements || []).filter((el) => el && !el.isDeleted);
    const nextRevision = (state.revision || 0) + 1;

    const scene = {
      type: "excalidraw",
      version: 2,
      source: "antigravity-excalidraw-board",
      elements: activeElements,
      appState: {
        viewBackgroundColor:
          appState?.viewBackgroundColor ||
          current.appState?.viewBackgroundColor ||
          "#ffffff",
      },
      files: {},
    };

    fs.mkdirSync(path.dirname(canonical), { recursive: true });
    fs.writeFileSync(canonical, JSON.stringify(scene, null, 2), "utf-8");
    writeFileState(canonical, { ...state, revision: nextRevision });

    return readBoardFile(canonical);
  }

  function renameBoardFile(oldFilePath, newTitle) {
    const oldCanon = path.resolve(expandHome(oldFilePath));
    const dir = path.dirname(oldCanon);
    const targetPath = allocateUniqueFilePath(dir, newTitle, oldCanon);

    if (fs.existsSync(oldCanon) && oldCanon !== targetPath) {
      fs.mkdirSync(dir, { recursive: true });
      fs.renameSync(oldCanon, targetPath);
      const migrated = migrateFileState(oldCanon, targetPath);
      writeFileState(targetPath, {
        ...migrated,
        revision: (migrated.revision || 0) + 1,
      });
    } else if (fs.existsSync(oldCanon)) {
      const state = readFileState(oldCanon);
      writeFileState(oldCanon, {
        ...state,
        revision: (state.revision || 0) + 1,
      });
    }

    return readBoardFile(targetPath);
  }

  function copyBoardToScope(
    sourceFilePath,
    targetScopeDir,
    { title, elements, appState } = {}
  ) {
    const source = readBoardFile(sourceFilePath);
    const desiredTitle = title || source.title;
    const targetPath = allocateUniqueFilePath(targetScopeDir, desiredTitle);
    return writeBoardFile(targetPath, {
      elements: elements !== undefined ? elements : source.elements,
      appState: appState || source.appState,
    });
  }

  function listBoardsInScope(scopeDir) {
    const resolvedScope = path.resolve(scopeDir);
    if (!fs.existsSync(resolvedScope)) return [];
    let entries;
    try {
      entries = fs.readdirSync(resolvedScope);
    } catch {
      return [];
    }
    const boards = [];
    for (const file of entries) {
      if (!file.toLowerCase().endsWith(".excalidraw")) continue;
      const fullPath = path.join(resolvedScope, file);
      try {
        const stat = fs.statSync(fullPath);
        if (!stat.isFile()) continue;
      } catch {
        continue;
      }
      const b = readBoardFile(fullPath);
      boards.push({
        board_id: b.board_id,
        title: b.title,
        revision: b.revision,
        element_count: b.elements.length,
        updated_at: b.updated_at,
        file_path: b.file_path,
      });
    }
    boards.sort((a, b) =>
      String(b.updated_at || "").localeCompare(String(a.updated_at || ""))
    );
    return boards;
  }

  return {
    DATA_DIR,
    SETTINGS_FILE,
    DEFAULT_GLOBAL_BOARDS_DIR,
    readSettings,
    readFileState,
    readCheckpoints,
    recordCheckpoint,
    normalizeWorkspaceDir,
    resolveScopeDir,
    registerProject,
    validateWorkspaceDir,
    listScopes,
    describeScope,
    getActiveState,
    setActiveState,
    boardFilePathInScope,
    allocateUniqueFilePath,
    readBoardFile,
    writeBoardFile,
    renameBoardFile,
    copyBoardToScope,
    listBoardsInScope,
    isPathInScope,
  };
}
