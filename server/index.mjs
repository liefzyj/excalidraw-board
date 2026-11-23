#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  computeSemanticDiff,
  formatDiffBlock,
  summarizeElements,
} from "./diff.mjs";
import { createStorage, safeFileStem } from "./storage.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = "ui://excalidraw-board/app.html";
const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";
const SMALL_BOARD_RAW_THRESHOLD = 25;

function parseArg(prefix, fallback) {
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

const DATA_DIR = parseArg(
  "--data_dir=",
  process.env.EXCALIDRAW_BOARD_DATA_DIR ||
    path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "excalidraw-board")
);
const HTML_PATH = parseArg(
  "--html=",
  process.env.EXCALIDRAW_BOARD_HTML || path.resolve(__dirname, "..", "dist", "src", "app.html")
);
const VENDOR_DIR = parseArg(
  "--vendor_dir=",
  process.env.EXCALIDRAW_BOARD_VENDOR_DIR || path.resolve(__dirname, "..", "dist", "vendor")
);
const CLI_SMART_DIFF_OVERRIDE = parseArg(
  "--smart_diff=",
  process.env.EXCALIDRAW_SMART_DIFF ?? ""
);
const CLI_GLOBAL_BOARDS_DIR_OVERRIDE = parseArg(
  "--global_boards_dir=",
  process.env.EXCALIDRAW_GLOBAL_BOARDS_DIR ?? ""
);

const storage = createStorage({
  dataDir: DATA_DIR,
  cliSmartDiffOverride: CLI_SMART_DIFF_OVERRIDE,
  cliGlobalBoardsDirOverride: CLI_GLOBAL_BOARDS_DIR_OVERRIDE,
});

function toCompactElements(elements, filterIds) {
  let list = (elements || []).filter((el) => el && !el.isDeleted);
  if (Array.isArray(filterIds) && filterIds.length > 0) {
    const idSet = new Set(filterIds.map((id) => String(id)));
    list = list.filter(
      (el) => idSet.has(el.id) || (el.containerId && idSet.has(el.containerId))
    );
  }
  return list.map((el) => {
    const out = {
      id: el.id,
      type: el.type,
      x: Math.round(el.x ?? 0),
      y: Math.round(el.y ?? 0),
      width: Math.round(el.width ?? 0),
      height: Math.round(el.height ?? 0),
    };
    if (el.text !== undefined) out.text = el.text;
    if (el.label !== undefined) out.label = el.label;
    if (el.containerId) out.containerId = el.containerId;
    if (el.backgroundColor && el.backgroundColor !== "transparent")
      out.backgroundColor = el.backgroundColor;
    if (el.strokeColor) out.strokeColor = el.strokeColor;
    if (el.strokeStyle && el.strokeStyle !== "solid")
      out.strokeStyle = el.strokeStyle;
    if (el.startBinding?.elementId) out.startBinding = el.startBinding;
    if (el.endBinding?.elementId) out.endBinding = el.endBinding;
    if (Array.isArray(el.points)) out.points = el.points;
    if (Array.isArray(el.boundElements) && el.boundElements.length)
      out.boundElements = el.boundElements;
    return out;
  });
}

function isUntitledBoardTitle(title) {
  return /^untitled(?:$|[-_\s])/i.test(String(title || "").trim());
}

function parseElementsInput(elementsInput) {
  if (elementsInput === undefined || elementsInput === null) return undefined;
  if (Array.isArray(elementsInput)) return elementsInput;
  if (typeof elementsInput === "string") {
    const trimmed = elementsInput.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      throw new Error("elements JSON must be an array");
    }
    return parsed;
  }
  throw new Error("elements must be a JSON array or JSON array string");
}

function expandHome(p) {
  if (!p || typeof p !== "string") return p;
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

/**
 * Resolve caller scope and target file path for model-invoked tools (`open_board`, `read_board`).
 */
function resolveModelTarget(
  args,
  settings,
  { allowActiveScopeWhenUnscoped = false, defaultToNewWhenNoFile = false } = {}
) {
  const callerWorkspaceDir = storage.normalizeWorkspaceDir(args.workspace_dir);
  if (callerWorkspaceDir) {
    storage.registerProject(callerWorkspaceDir);
  }
  const active = storage.getActiveState(settings);

  const callerScopeDir = callerWorkspaceDir
    ? storage.resolveScopeDir(callerWorkspaceDir, settings)
    : allowActiveScopeWhenUnscoped && !args.file_path && !args.board_id
    ? active.scope_dir
    : settings.globalBoardsDir;

  let targetFilePath = null;
  if (args.file_path && String(args.file_path).trim()) {
    targetFilePath = path.resolve(expandHome(String(args.file_path).trim()));
  } else if (args.board_id && String(args.board_id).trim()) {
    targetFilePath = storage.boardFilePathInScope(callerScopeDir, args.board_id);
  } else if (!defaultToNewWhenNoFile) {
    if (
      active.file_path &&
      storage.isPathInScope(active.file_path, callerScopeDir) &&
      fs.existsSync(active.file_path)
    ) {
      targetFilePath = active.file_path;
    } else {
      const inScopeBoards = storage.listBoardsInScope(callerScopeDir);
      if (inScopeBoards.length > 0) {
        targetFilePath = inScopeBoards[0].file_path;
      } else if (args.title && String(args.title).trim()) {
        targetFilePath = storage.boardFilePathInScope(callerScopeDir, args.title);
      }
    }
  } else if (args.title && String(args.title).trim()) {
    targetFilePath = storage.boardFilePathInScope(callerScopeDir, args.title);
  }

  const isCrossScope =
    Boolean(targetFilePath) && !storage.isPathInScope(targetFilePath, callerScopeDir);

  return {
    callerWorkspaceDir,
    callerScopeDir,
    targetFilePath,
    isCrossScope,
  };
}

const server = new McpServer(
  {
    name: "excalidraw-board",
    version: "1.2.1",
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

async function detectHostWorkspaceRoots() {
  try {
    const caps = server.server.getClientCapabilities?.();
    if (!caps?.roots) return [];
    const res = await Promise.race([
      server.server.listRoots(),
      new Promise((resolve) => setTimeout(() => resolve(null), 120)),
    ]);
    if (!res || !Array.isArray(res.roots)) return [];
    const dirs = [];
    for (const root of res.roots) {
      if (!root?.uri || !String(root.uri).startsWith("file://")) continue;
      try {
        const fsPath = path.resolve(fileURLToPath(root.uri));
        if (fs.existsSync(fsPath) && fs.statSync(fsPath).isDirectory()) {
          dirs.push(fsPath);
        }
      } catch {}
    }
    return [...new Set(dirs)];
  } catch {
    return [];
  }
}

server.registerResource(
  "excalidraw-board-ui",
  APP_URI,
  {
    title: "Excalidraw Board",
    description: "Interactive Excalidraw whiteboard in Antigravity side pane",
    mimeType: RESOURCE_MIME_TYPE,
  },
  async () => {
    const html = fs.existsSync(HTML_PATH)
      ? fs.readFileSync(HTML_PATH, "utf-8")
      : `<!doctype html><html><body><p>UI bundle missing at ${HTML_PATH}. Run npm run build.</p></body></html>`;
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          _meta: {
            ui: {
              csp: {
                resourceDomains: ["https://esm.sh"],
                connectDomains: ["https://esm.sh"],
              },
              prefersBorder: false,
            },
          },
        },
      ],
    };
  }
);

// 1. open_board
server.registerTool(
  "open_board",
  {
    title: "Excalidraw",
    description:
      "Open or update the bidirectional Excalidraw whiteboard in Antigravity's side pane. " +
      "Pass `workspace_dir` (current project root) when working inside a project so boards are stored cleanly as `<workspace_dir>/.excalidraw/<name>.excalidraw`; " +
      "omit `workspace_dir` in non-project conversations to use the neutral global folder (`~/Documents/Excalidraw/`). " +
      "To rename a board (required when handling any `untitled-*` board), pass its `board_id` (or `file_path`) with a concise task-appropriate `title` (use mode='open' if not changing elements) — the `.excalidraw` file is renamed in place on disk. " +
      "Cross-scope safety: modifying a board outside the current conversation's scope requires explicit user confirmation via `cross_scope_action` ('edit_in_place' or 'copy_to_workspace').",
    inputSchema: {
      workspace_dir: z
        .string()
        .optional()
        .describe("Absolute path to the current project root (stores boards under `<workspace_dir>/.excalidraw/`). Omit in non-project chats and pass `scope: 'global'`."),
      scope: z
        .enum(["global"])
        .optional()
        .describe("Pass `scope: 'global'` in non-project conversations to open the global neutral folder (`~/Documents/Excalidraw/`) directly without triggering the manual-open project picker."),
      board_id: z
        .string()
        .optional()
        .describe("Board filename stem inside the current scope (e.g. '用户登录流程' or 'untitled-261123-1220')."),
      title: z
        .string()
        .optional()
        .describe("Board display title / filename stem. Passing a new title for an existing board renames the `.excalidraw` file in place."),
      elements: z
        .union([z.string(), z.array(z.any())])
        .optional()
        .describe("Optional Excalidraw elements array (or JSON string). Supports skeleton elements with `label: { text }` or full v2 elements."),
      mode: z
        .enum(["open", "replace", "append"])
        .optional()
        .describe("When elements are provided: 'replace' (default) replaces canvas; 'append' adds on top of existing elements; 'open' opens/renames saved state."),
      file_path: z
        .string()
        .optional()
        .describe("Optional absolute path to a specific `.excalidraw` file (for reading/opening or cross-scope operations)."),
      cross_scope_action: z
        .enum(["edit_in_place", "copy_to_workspace"])
        .optional()
        .describe("Required after user confirmation when modifying a board outside the current scope: 'edit_in_place' modifies original file; 'copy_to_workspace' copies to current scope and edits the copy."),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Excalidraw" },
          { type: "global", title: "Excalidraw" },
        ],
      },
    },
  },
  async (args = {}) => {
    const settings = storage.readSettings();
    const parsedElements = parseElementsInput(args.elements);
    const mode = args.mode || (parsedElements !== undefined ? "replace" : "open");
    const isPlainUiOpen =
      !args.workspace_dir &&
      !args.scope &&
      !args.board_id &&
      !args.file_path &&
      parsedElements === undefined &&
      !args.title;

    let effectiveArgs = args;
    let hostRoots = [];
    if (isPlainUiOpen) {
      hostRoots = await detectHostWorkspaceRoots();
      if (hostRoots.length === 1) {
        effectiveArgs = { ...args, workspace_dir: hostRoots[0] };
      } else if (settings.promptScopeOnManualOpen) {
        const scopes = storage.listScopes(settings, hostRoots);
        const globalInfo = storage.describeScope(settings.globalBoardsDir, settings);
        const boards = storage.listBoardsInScope(settings.globalBoardsDir);
        const active = storage.getActiveState(settings);
        return {
          content: [
            {
              type: "text",
              text: "已手动打开 Excalidraw 画板，等待选择目标项目或全局目录。",
            },
          ],
          structuredContent: {
            needs_scope_pick: true,
            board_id: "",
            title: "New",
            revision: 0,
            elements: [],
            appState: { viewBackgroundColor: "#ffffff" },
            file_path: null,
            active_board_id: active.board_id || "",
            active_scope_dir: active.scope_dir,
            active_file_path: active.file_path || null,
            scope_dir: settings.globalBoardsDir,
            scope_label: globalInfo.label,
            scopes,
            summary: "画板当前为空（0 个元素）。",
            boards,
            smart_diff: settings.smartDiff,
          },
        };
      }
    }

    const { callerWorkspaceDir, callerScopeDir, targetFilePath, isCrossScope } =
      resolveModelTarget(effectiveArgs, settings, {
        allowActiveScopeWhenUnscoped: false,
        defaultToNewWhenNoFile: true,
      });

    // No board/file specified and no elements to write -> land cleanly on `<scope> / New`
    if (!targetFilePath && parsedElements === undefined) {
      const scopeInfo = storage.describeScope(callerScopeDir, settings);
      const boards = storage.listBoardsInScope(callerScopeDir);
      const scopes = storage.listScopes(settings, hostRoots);
      storage.setActiveState({
        scope_dir: callerScopeDir,
        workspace_dir: callerWorkspaceDir ?? scopeInfo.workspace_dir,
        board_id: null,
        file_path: null,
      });
      return {
        content: [
          {
            type: "text",
            text: `已在侧边栏打开 Excalidraw 画板（${scopeInfo.is_global ? "全局" : scopeInfo.label} / New，当前目录已有 ${boards.length} 张画板）。`,
          },
        ],
        structuredContent: {
          needs_scope_pick: false,
          board_id: "",
          title: "New",
          revision: 0,
          elements: [],
          appState: { viewBackgroundColor: "#ffffff" },
          file_path: null,
          active_board_id: "",
          active_scope_dir: callerScopeDir,
          active_file_path: null,
          scope_dir: callerScopeDir,
          scope_label: scopeInfo.label,
          scopes,
          summary: "画板当前为空（0 个元素）。",
          boards,
          smart_diff: settings.smartDiff,
        },
      };
    }

    const effectivePath =
      targetFilePath ||
      storage.allocateUniqueFilePath(
        callerScopeDir,
        args.title || args.board_id || "untitled"
      );

    const existing = storage.readBoardFile(effectivePath);
    const desiredTitle =
      args.title && String(args.title).trim()
        ? String(args.title).trim()
        : null;
    const wantsRename =
      Boolean(desiredTitle) &&
      existing.exists &&
      safeFileStem(desiredTitle) !== existing.board_id;
    const isWriteElements = parsedElements !== undefined && mode !== "open";
    const isMutation = isWriteElements || wantsRename;

    // Hard cross-scope write guardrail: require explicit user confirmation
    if (isCrossScope && isMutation && !args.cross_scope_action) {
      const callerInfo = storage.describeScope(callerScopeDir, settings);
      return {
        content: [
          {
            type: "text",
            text:
              `[需要用户确认：跨作用域修改已拦截]\n` +
              `目标画板位于: ${effectivePath}\n` +
              `当前对话作用域: ${callerScopeDir} (${callerInfo.label})\n` +
              `未执行任何写入，原文件保持不变。请先询问用户确认以下方式之一后再重试 open_board：\n` +
              `1) 在原位置直接修改：重试并传 cross_scope_action="edit_in_place"\n` +
              `2) 复制一份到当前作用域后再修改：重试并传 cross_scope_action="copy_to_workspace"`,
          },
        ],
        structuredContent: {
          blocked_cross_scope: true,
          target_file_path: effectivePath,
          caller_scope_dir: callerScopeDir,
          caller_scope_label: callerInfo.label,
        },
      };
    }

    let board = existing;

    if (isCrossScope && isMutation && args.cross_scope_action === "copy_to_workspace") {
      const nextElements =
        mode === "append" && parsedElements !== undefined
          ? [...existing.elements, ...parsedElements]
          : parsedElements !== undefined
          ? parsedElements
          : existing.elements;
      board = storage.copyBoardToScope(effectivePath, callerScopeDir, {
        title: desiredTitle || existing.title,
        elements: nextElements,
        appState: existing.appState,
      });
    } else if (isMutation) {
      let writePath = effectivePath;
      if (wantsRename) {
        board = storage.renameBoardFile(effectivePath, desiredTitle);
        writePath = board.file_path;
      }
      if (mode === "append" && parsedElements !== undefined) {
        board = storage.writeBoardFile(writePath, {
          elements: [...board.elements, ...parsedElements],
          appState: board.appState,
        });
      } else if (mode === "replace" && parsedElements !== undefined) {
        board = storage.writeBoardFile(writePath, {
          elements: parsedElements,
          appState: board.appState,
        });
      }
    }

    // Determine which scope the resulting board belongs to and sync active state
    const resultScopeDir = board.scope_dir;
    const resultScopeInfo = storage.describeScope(resultScopeDir, settings);
    if (!isCrossScope || args.cross_scope_action === "copy_to_workspace" || !isPlainUiOpen) {
      if (!isCrossScope || args.cross_scope_action === "copy_to_workspace") {
        storage.setActiveState({
          scope_dir: resultScopeDir,
          workspace_dir: callerWorkspaceDir ?? resultScopeInfo.workspace_dir,
          board_id: board.board_id,
          file_path: board.file_path,
        });
      }
    }

    // Record AI checkpoint on actual writes or renames after read (never on plain UI open)
    if (settings.smartDiff) {
      const aiRenamedAfterRead =
        wantsRename && storage.readCheckpoints(board.file_path).length > 0;
      if (isWriteElements || aiRenamedAfterRead || args.cross_scope_action === "copy_to_workspace") {
        storage.recordCheckpoint(board.file_path, board.revision, board.elements);
      }
    }

    const summary = summarizeElements(board.elements);
    const boards = storage.listBoardsInScope(resultScopeDir);
    const scopes = storage.listScopes(settings);
    const copiedNote =
      args.cross_scope_action === "copy_to_workspace"
        ? `\n（已从原文件复制到当前作用域并保留原文件不变：${board.file_path}）`
        : "";

    return {
      content: [
        {
          type: "text",
          text:
            `已在侧边栏打开/更新 Excalidraw 画板（board_id="${board.board_id}", r${board.revision}, 文件="${board.file_path}"）。` +
            copiedNote +
            `\n${summary}`,
        },
      ],
      structuredContent: {
        board_id: board.board_id,
        title: board.title,
        revision: board.revision,
        elements: board.elements,
        appState: board.appState,
        file_path: board.file_path,
        scope_dir: resultScopeDir,
        scope_label: resultScopeInfo.label,
        scopes,
        summary,
        boards,
        smart_diff: settings.smartDiff,
      },
    };
  }
);

// 2. read_board
server.registerTool(
  "read_board",
  {
    title: "Read Excalidraw Board",
    description:
      "Read the latest persisted state of an Excalidraw board, including all manual edits the user made in the side pane. " +
      "Pass `workspace_dir` (current project root) when working inside a project; omit `workspace_dir` in non-project conversations to use `~/Documents/Excalidraw/`. " +
      "You may read any `.excalidraw` file across scopes freely by passing `file_path`. If the file is outside the current scope, you MUST ask the user before modifying it (edit in place vs copy to current scope). " +
      "When smartDiff mode is enabled (default), returns a content-focused semantic diff since the last AI checkpoint plus a complete lightweight structure summary; " +
      "for boards with >25 elements raw JSON is omitted by default—pass `include_raw: true` or `element_ids` to fetch exact geometry when editing. " +
      "Pass `since_revision` to diff against an earlier checkpoint when collaborating across multiple sessions. " +
      "If the board's title starts with `untitled`, you MUST rename it to a concise task-appropriate title via `open_board`.",
    inputSchema: {
      workspace_dir: z
        .string()
        .optional()
        .describe("Absolute path to the current project root (reads from `<workspace_dir>/.excalidraw/`). Omit in non-project chats."),
      board_id: z
        .string()
        .optional()
        .describe("Board filename stem inside the current scope (omit to read active board)."),
      file_path: z
        .string()
        .optional()
        .describe("Optional absolute path to any `.excalidraw` file on disk (cross-scope reading is always allowed)."),
      include_raw: z
        .boolean()
        .optional()
        .describe(
          "Include compact raw Excalidraw elements JSON. When smartDiff is enabled: auto-true for <=25 elements, false for >25 unless explicitly set."
        ),
      element_ids: z
        .array(z.string())
        .optional()
        .describe("Optional list of element IDs to return compact raw JSON for (includes bound text)."),
      since_revision: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Optional historical checkpoint revision to diff against (useful across multiple conversations)."),
      update_baseline: z
        .boolean()
        .optional()
        .describe("Whether to record this read as the new AI checkpoint baseline (default: true)."),
    },
  },
  async (args = {}) => {
    const settings = storage.readSettings();
    const { callerWorkspaceDir, callerScopeDir, targetFilePath, isCrossScope } = resolveModelTarget(
      args,
      settings,
      { allowActiveScopeWhenUnscoped: !args.workspace_dir && !args.file_path && !args.board_id }
    );

    if (!targetFilePath) {
      const scopeInfo = storage.describeScope(callerScopeDir, settings);
      return {
        content: [
          {
            type: "text",
            text: `当前作用域（${scopeInfo.label}: ${callerScopeDir}）下还没有已保存的画板。`,
          },
        ],
        structuredContent: {
          board_id: null,
          title: null,
          revision: 0,
          file_path: null,
          scope_dir: callerScopeDir,
          scope_label: scopeInfo.label,
          smart_diff: settings.smartDiff,
          summary: "画板当前为空（0 个元素）。",
          elements: [],
        },
      };
    }

    const board = storage.readBoardFile(targetFilePath);
    const summary = summarizeElements(board.elements);
    const hasFilterIds = Array.isArray(args.element_ids) && args.element_ids.length > 0;
    const needsRename = isUntitledBoardTitle(board.title);
    const callerScopeInfo = storage.describeScope(callerScopeDir, settings);

    const textParts = [
      `画板: ${board.title} (board_id="${board.board_id}", revision=r${board.revision}, updated_at=${board.updated_at || "never"})`,
      `文件路径: ${board.file_path}`,
      isCrossScope
        ? `[跨作用域只读提示] 该画板位于 "${board.scope_dir}"，不在当前对话作用域 "${callerScopeDir}" (${callerScopeInfo.label}) 内。读取已放行；若后续需要修改，请先询问用户：是在原位置直接修改（cross_scope_action="edit_in_place"），还是复制一份到当前作用域后再修改（cross_scope_action="copy_to_workspace"）。`
        : "",
      needsRename
        ? isCrossScope
          ? `[必须改名 · 跨作用域需先确认] 当前画板标题仍为临时名称 "${board.title}"（看到 untitled 画板即应改名，且改名属于修改操作）。因该画板不在当前作用域内，请先询问用户：是在原位置直接改名（cross_scope_action="edit_in_place"），还是复制到当前作用域后再改名（cross_scope_action="copy_to_workspace"）。`
          : `[必须改名] 当前画板标题仍为临时名称 "${board.title}"。只要看到 untitled 画板（即使仅查看不编辑画布内容），都必须立即根据当前内容/任务调用 open_board(${
              callerWorkspaceDir ? `workspace_dir="${callerWorkspaceDir}", ` : ""
            }board_id="${board.board_id}", title="<贴合当前内容的简短名称>", mode="open") 原地改名。`
        : "",
    ].filter(Boolean);

    let diffResult = null;
    let diffBaseRevision = null;

    if (settings.smartDiff) {
      const checkpoints = storage.readCheckpoints(board.file_path);
      if (args.since_revision !== undefined) {
        const match = checkpoints.find((cp) => cp.revision === args.since_revision);
        if (match) {
          diffBaseRevision = match.revision;
          diffResult = computeSemanticDiff(match.elements, board.elements);
          textParts.push("", formatDiffBlock(diffResult, match.revision));
        } else {
          const available = checkpoints.map((cp) => `r${cp.revision}`).join(", ");
          textParts.push(
            "",
            `【本次内容变化】\n- 未找到 r${args.since_revision} 的历史快照${
              available ? `（当前保留检查点：${available}）` : "（尚无历史检查点）"
            }，请直接参考下方完整结构摘要。`
          );
        }
      } else if (checkpoints.length > 0) {
        const latest = checkpoints[checkpoints.length - 1];
        diffBaseRevision = latest.revision;
        diffResult = computeSemanticDiff(latest.elements, board.elements);
        textParts.push("", formatDiffBlock(diffResult, latest.revision));
      } else {
        textParts.push(
          "",
          "【本次内容变化】\n- 首次读取该画板（无历史基线），以下为完整内容。"
        );
      }

      textParts.push("", "【当前完整结构摘要】", summary);

      if (hasFilterIds) {
        const compactFiltered = toCompactElements(board.elements, args.element_ids);
        textParts.push("", "【指定元素精简 JSON】", JSON.stringify(compactFiltered));
      } else {
        const shouldIncludeRaw =
          args.include_raw !== undefined
            ? args.include_raw
            : board.elements.length <= SMALL_BOARD_RAW_THRESHOLD;
        if (shouldIncludeRaw) {
          const compactRaw = toCompactElements(board.elements);
          textParts.push("", "【精简元素 JSON】", JSON.stringify(compactRaw));
        } else if (args.include_raw === undefined) {
          textParts.push(
            "",
            `（当前画板共 ${board.elements.length} 个元素，已省略全量原始 JSON 以聚焦内容语义；如需精确坐标/属性以修改画板，可传 include_raw: true 或 element_ids: [...] 按需拉取。）`
          );
        }
      }

      if (args.update_baseline !== false && board.exists) {
        storage.recordCheckpoint(board.file_path, board.revision, board.elements);
      }
    } else {
      textParts.push("", summary);
      const includeRaw = args.include_raw !== false || hasFilterIds;
      if (includeRaw) {
        const compactRaw = toCompactElements(
          board.elements,
          hasFilterIds ? args.element_ids : undefined
        );
        textParts.push(
          "",
          hasFilterIds ? "【指定元素精简 JSON】" : "【精简元素 JSON】",
          JSON.stringify(compactRaw)
        );
      }
    }

    return {
      content: [{ type: "text", text: textParts.join("\n") }],
      structuredContent: {
        board_id: board.board_id,
        title: board.title,
        revision: board.revision,
        updated_at: board.updated_at,
        file_path: board.file_path,
        scope_dir: board.scope_dir,
        cross_scope: isCrossScope,
        caller_scope_dir: callerScopeDir,
        smart_diff: settings.smartDiff,
        diff_base_revision: diffBaseRevision,
        diff: diffResult,
        summary,
        elements: board.elements,
      },
    };
  }
);

// 3. list_boards
server.registerTool(
  "list_boards",
  {
    title: "List Excalidraw Boards",
    description:
      "List saved Excalidraw boards in the specified project (`<workspace_dir>/.excalidraw/`) or global neutral folder (`~/Documents/Excalidraw/`).",
    inputSchema: {
      workspace_dir: z
        .string()
        .optional()
        .describe("Optional project root path. Omit to list the global neutral Excalidraw folder."),
    },
  },
  async (args = {}) => {
    const settings = storage.readSettings();
    const ws = storage.normalizeWorkspaceDir(args.workspace_dir);
    if (ws) storage.registerProject(ws);
    const scopeDir = storage.resolveScopeDir(ws, settings);
    const scopeInfo = storage.describeScope(scopeDir, settings);
    const boards = storage.listBoardsInScope(scopeDir);
    const active = storage.getActiveState(settings);
    const scopes = storage.listScopes(settings);

    return {
      content: [
        {
          type: "text",
          text: boards.length
            ? `作用域: ${scopeInfo.label} (${scopeDir})\n当前活跃画板: ${active.board_id || "无"}\n` +
              JSON.stringify(boards, null, 2)
            : `作用域: ${scopeInfo.label} (${scopeDir}) 下还没有已保存的画板。`,
        },
      ],
      structuredContent: {
        scope_dir: scopeDir,
        scope_label: scopeInfo.label,
        active_board_id: active.board_id,
        active_scope_dir: active.scope_dir,
        boards,
        scopes,
      },
    };
  }
);

// 4. App-only tool: save_board_state
server.registerTool(
  "save_board_state",
  {
    title: "Save board state (app-only)",
    description: "Persist user edits from the Excalidraw side pane immediately.",
    inputSchema: {
      scope_dir: z.string().optional(),
      board_id: z.string().optional(),
      file_path: z.string().optional(),
      title: z.string().optional(),
      elements: z.array(z.any()),
      app_state: z.record(z.any()).optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args) => {
    const settings = storage.readSettings();
    const active = storage.getActiveState(settings);

    let targetPath;
    if (args.file_path && String(args.file_path).trim()) {
      targetPath = path.resolve(expandHome(String(args.file_path).trim()));
    } else {
      const scopeDir = args.scope_dir
        ? path.resolve(expandHome(args.scope_dir))
        : active.scope_dir || settings.globalBoardsDir;
      const name = args.board_id || args.title || active.board_id || "untitled";
      targetPath = storage.boardFilePathInScope(scopeDir, name);
    }

    const saved = storage.writeBoardFile(targetPath, {
      elements: args.elements || [],
      appState: args.app_state,
    });
    const scopeInfo = storage.describeScope(saved.scope_dir, settings);
    storage.setActiveState({
      scope_dir: saved.scope_dir,
      workspace_dir: scopeInfo.workspace_dir,
      board_id: saved.board_id,
      file_path: saved.file_path,
    });

    const summary = summarizeElements(saved.elements);
    return {
      content: [{ type: "text", text: `Saved r${saved.revision}` }],
      structuredContent: {
        ok: true,
        board_id: saved.board_id,
        title: saved.title,
        revision: saved.revision,
        count: saved.elements.length,
        file_path: saved.file_path,
        scope_dir: saved.scope_dir,
        scope_label: scopeInfo.label,
        scopes: storage.listScopes(settings),
        summary,
        boards: storage.listBoardsInScope(saved.scope_dir),
        smart_diff: settings.smartDiff,
      },
    };
  }
);

// 5. App-only tool: get_board_state
server.registerTool(
  "get_board_state",
  {
    title: "Get board state (app-only)",
    description: "Fetch the latest persisted board state (defaults to active scope and board).",
    inputSchema: {
      scope_dir: z.string().optional(),
      workspace_dir: z.string().optional(),
      board_id: z.string().optional(),
      file_path: z.string().optional(),
      set_active: z.boolean().optional(),
      set_active_scope: z.boolean().optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args = {}) => {
    const settings = storage.readSettings();
    let active = storage.getActiveState(settings);

    let explicitScopeDir = args.scope_dir
      ? path.resolve(expandHome(args.scope_dir))
      : null;

    if (args.workspace_dir && String(args.workspace_dir).trim()) {
      const check = storage.validateWorkspaceDir(args.workspace_dir);
      if (!check.ok) {
        return {
          content: [{ type: "text", text: check.error }],
          structuredContent: {
            error: check.error,
            scopes: storage.listScopes(settings),
          },
        };
      }
      storage.registerProject(check.workspace_dir);
      explicitScopeDir = check.scope_dir;
    }

    const resolvedScopeDir = explicitScopeDir
      ? explicitScopeDir
      : args.file_path
      ? path.dirname(path.resolve(expandHome(args.file_path)))
      : active.scope_dir || settings.globalBoardsDir;

    const scopeInfo = storage.describeScope(resolvedScopeDir, settings);
    const boards = storage.listBoardsInScope(resolvedScopeDir);
    const scopes = storage.listScopes(settings);

    let targetPath = null;
    if (args.file_path && String(args.file_path).trim()) {
      targetPath = path.resolve(expandHome(String(args.file_path).trim()));
    } else if (args.board_id && String(args.board_id).trim()) {
      targetPath = storage.boardFilePathInScope(resolvedScopeDir, args.board_id);
    } else if (
      !args.set_active_scope &&
      active.file_path &&
      storage.isPathInScope(active.file_path, resolvedScopeDir) &&
      fs.existsSync(active.file_path)
    ) {
      targetPath = active.file_path;
    }

    if (args.set_active_scope || (args.set_active && targetPath)) {
      const targetBoardId = targetPath
        ? path.basename(targetPath, ".excalidraw")
        : null;
      active = storage.setActiveState({
        scope_dir: resolvedScopeDir,
        workspace_dir: scopeInfo.workspace_dir,
        board_id: targetBoardId,
        file_path: targetPath,
      });
    }

    if (!targetPath) {
      return {
        content: [{ type: "text", text: "Empty scope" }],
        structuredContent: {
          board_id: "",
          active_board_id: active.board_id || "",
          active_scope_dir: active.scope_dir,
          active_file_path: active.file_path || null,
          title: "New",
          revision: 0,
          elements: [],
          appState: { viewBackgroundColor: "#ffffff" },
          file_path: null,
          scope_dir: resolvedScopeDir,
          scope_label: scopeInfo.label,
          scopes,
          summary: "画板当前为空（0 个元素）。",
          boards,
          smart_diff: settings.smartDiff,
        },
      };
    }

    const board = storage.readBoardFile(targetPath);
    const summary = summarizeElements(board.elements);
    return {
      content: [{ type: "text", text: `Loaded r${board.revision}` }],
      structuredContent: {
        board_id: board.board_id,
        active_board_id: active.board_id || "",
        active_scope_dir: active.scope_dir,
        active_file_path: active.file_path || null,
        title: board.title,
        revision: board.revision,
        elements: board.elements,
        appState: board.appState,
        file_path: board.file_path,
        scope_dir: resolvedScopeDir,
        scope_label: scopeInfo.label,
        scopes,
        summary,
        boards,
        smart_diff: settings.smartDiff,
      },
    };
  }
);

// 6. App-only tool: get_vendor_chunk (serves locally prebuilt gzipped Excalidraw chunks under 500 KB each)
let vendorCache = { mtimeMs: 0, manifest: null, chunks: new Map() };

function loadVendorChunk(index) {
  const manifestPath = path.join(VENDOR_DIR, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    return { error: "Local Excalidraw chunks missing; run npm run build" };
  }
  const stat = fs.statSync(manifestPath);
  if (vendorCache.mtimeMs !== stat.mtimeMs || !vendorCache.manifest) {
    vendorCache = {
      mtimeMs: stat.mtimeMs,
      manifest: JSON.parse(fs.readFileSync(manifestPath, "utf-8")),
      chunks: new Map(),
    };
  }
  const manifest = vendorCache.manifest;
  const idx = Number(index) || 0;
  if (idx < 0 || idx >= manifest.totalChunks) {
    return { error: `Chunk index out of range: ${idx} / ${manifest.totalChunks}` };
  }
  let data = vendorCache.chunks.get(idx);
  if (!data) {
    const chunkMeta = manifest.chunks[idx];
    const chunkPath = path.join(VENDOR_DIR, chunkMeta.file);
    data = fs.readFileSync(chunkPath, "utf-8");
    vendorCache.chunks.set(idx, data);
  }
  return {
    index: idx,
    total_chunks: manifest.totalChunks,
    version: manifest.version,
    data,
  };
}

server.registerTool(
  "get_vendor_chunk",
  {
    title: "Get Excalidraw vendor chunk (app-only)",
    description: "Fetch one gzipped base64 chunk of the locally built Excalidraw core bundle.",
    inputSchema: {
      index: z.number().int().nonnegative().optional(),
    },
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args = {}) => {
    const payload = loadVendorChunk(args.index ?? 0);
    return {
      content: [
        {
          type: "text",
          text: payload.error
            ? payload.error
            : `chunk ${payload.index}/${payload.total_chunks}`,
        },
      ],
      structuredContent: payload,
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[excalidraw-board] Fatal error:", err);
  process.exit(1);
});
