import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { BoardPicker, type ScopeSummary } from "./components/BoardPicker";
import { ScopePickerOverlay } from "./components/ScopePickerOverlay";
import {
  loadLocalExcalidraw,
  type LocalExcalidrawModule,
} from "./utils/loadLocalExcalidraw";
import {
  NEW_BOARD_ID,
  allocateUntitledBoardName,
  computeSignature,
  getActiveElements,
  normalizeElements,
  type BoardSummary,
} from "./utils/boardNaming";

interface BoardPayload {
  board_id?: string;
  active_board_id?: string;
  active_scope_dir?: string;
  active_file_path?: string | null;
  title?: string;
  revision?: number;
  count?: number;
  elements?: any[];
  appState?: Record<string, any>;
  file_path?: string | null;
  scope_dir?: string;
  scope_label?: string;
  scopes?: ScopeSummary[];
  summary?: string;
  boards?: BoardSummary[];
  smart_diff?: boolean;
  blocked_cross_scope?: boolean;
  needs_scope_pick?: boolean;
  error?: string;
}

function buildModelContextText(params: {
  boardId: string;
  title: string;
  filePath?: string | null;
  revision: number;
  count: number;
  summary?: string;
  smartDiff?: boolean;
}): string {
  if (params.smartDiff === false) {
    return `[Excalidraw Board (board_id=${params.boardId}, r${params.revision})]\n${params.summary || ""}`;
  }
  const pathPart = params.filePath ? `, file_path="${params.filePath}"` : "";
  return `[Excalidraw Board] Open "${params.title}" (board_id="${params.boardId}"${pathPart}, r${params.revision}, ${params.count} elements). Call read_board to inspect content or recent changes.`;
}

export function ExcalidrawBoardApp() {
  const appRef = useRef<App | null>(null);
  const apiRef = useRef<any>(null);

  const [initialData, setInitialData] = useState<{
    elements: any[];
    appState: Record<string, any>;
    scrollToContent: boolean;
  } | null>(null);

  const [boardId, setBoardId] = useState("");
  const boardIdRef = useRef("");
  const filePathRef = useRef<string | null>(null);
  const [scopeDir, setScopeDir] = useState("");
  const scopeDirRef = useRef("");
  const [scopeLabel, setScopeLabel] = useState("");
  const [scopes, setScopes] = useState<ScopeSummary[]>([]);
  const [needsScopePick, setNeedsScopePick] = useState(false);
  const needsScopePickRef = useRef(false);
  const [readyForToolbar, setReadyForToolbar] = useState(false);
  const [excalidrawMod, setExcalidrawMod] = useState<LocalExcalidrawModule | null>(null);
  const [vendorError, setVendorError] = useState<string | null>(null);
  const excalidrawModRef = useRef<LocalExcalidrawModule | null>(null);

  const [isDraft, setIsDraft] = useState(false);
  const isDraftRef = useRef(false);
  const [draftHasElements, setDraftHasElements] = useState(false);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const boardsRef = useRef<BoardSummary[]>([]);
  const [title, setTitle] = useState("Excalidraw");
  const revisionRef = useRef(0);
  const [hostTheme, setHostTheme] = useState<"light" | "dark">("light");
  const [canMessage, setCanMessage] = useState(false);
  const canUpdateContextRef = useRef(false);

  const initializedRef = useRef(false);
  const receivedToolResultRef = useRef(false);
  const lastSavedSigRef = useRef<string>("");
  const lastSeenActiveFileRef = useRef<string>("");
  const lastSeenActiveScopeRef = useRef<string>("");
  const requestSeqRef = useRef<number>(0);
  const suppressUntilRef = useRef<number>(0);
  const isSavingRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updateBoardsList = useCallback((nextBoards: BoardSummary[]) => {
    boardsRef.current = nextBoards;
    setBoards(nextBoards);
  }, []);

  const syncScopeMeta = useCallback((payload: BoardPayload) => {
    if (payload.scope_dir) {
      scopeDirRef.current = payload.scope_dir;
      setScopeDir(payload.scope_dir);
    }
    if (payload.scope_label) {
      setScopeLabel(payload.scope_label);
    }
    if (Array.isArray(payload.scopes)) {
      setScopes(payload.scopes);
    }
  }, []);

  const applyDraftToCanvas = useCallback(
    (payload?: BoardPayload) => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (payload) {
        syncScopeMeta(payload);
        if (Array.isArray(payload.boards)) {
          updateBoardsList(payload.boards);
        }
        if (payload.active_file_path !== undefined) {
          lastSeenActiveFileRef.current = payload.active_file_path || "";
        }
        if (payload.active_scope_dir || payload.scope_dir) {
          lastSeenActiveScopeRef.current =
            payload.active_scope_dir || payload.scope_dir || "";
        }
      }

      isDraftRef.current = true;
      setIsDraft(true);
      setDraftHasElements(false);
      boardIdRef.current = NEW_BOARD_ID;
      filePathRef.current = null;
      setBoardId(NEW_BOARD_ID);
      setTitle("New");
      revisionRef.current = 0;

      const bg = "#ffffff";
      lastSavedSigRef.current = computeSignature([], bg);
      suppressUntilRef.current = Date.now() + 250;
      initializedRef.current = true;
      setReadyForToolbar(true);

      const api = apiRef.current;
      if (!api) {
        setInitialData({
          elements: [],
          appState: { viewBackgroundColor: bg },
          scrollToContent: false,
        });
      } else {
        api.updateScene({
          elements: [],
          appState: {
            viewBackgroundColor: bg,
            selectedElementIds: {},
            selectedGroupIds: {},
            scrollX: 0,
            scrollY: 0,
            zoom: { value: 1 as any },
          },
          captureUpdate: excalidrawModRef.current?.CaptureUpdateAction?.NEVER,
        });
        try {
          api.history?.clear?.();
        } catch {}
      }
    },
    [syncScopeMeta, updateBoardsList]
  );

  const applyPayloadToCanvas = useCallback(
    (payload: BoardPayload, source: "ai" | "init") => {
      if (!payload || payload.blocked_cross_scope) return;

      // Cancel any queued save so an older render can never overwrite freshly loaded data
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      syncScopeMeta(payload);
      if (Array.isArray(payload.boards)) {
        updateBoardsList(payload.boards);
      }

      // Empty scope with no board file -> New draft state
      if (!payload.file_path && !payload.board_id && getActiveElements(payload.elements).length === 0) {
        applyDraftToCanvas(payload);
        return;
      }

      const prevFilePath = filePathRef.current;
      const prevBoardId = boardIdRef.current;
      const nextBoardId = payload.board_id || "default";
      const nextFilePath = payload.file_path ?? null;
      const switchedBoard =
        isDraftRef.current ||
        (nextFilePath && prevFilePath
          ? nextFilePath !== prevFilePath
          : prevBoardId !== nextBoardId);

      isDraftRef.current = false;
      setIsDraft(false);
      setDraftHasElements(false);
      boardIdRef.current = nextBoardId;
      filePathRef.current = nextFilePath;
      setBoardId(nextBoardId);

      const nextActiveFile = payload.active_file_path || nextFilePath || "";
      if (nextActiveFile) {
        lastSeenActiveFileRef.current = nextActiveFile;
      } else if (!lastSeenActiveFileRef.current || source === "ai") {
        lastSeenActiveFileRef.current = nextBoardId;
      }
      if (payload.active_scope_dir || payload.scope_dir) {
        lastSeenActiveScopeRef.current =
          payload.active_scope_dir || payload.scope_dir || "";
      }

      if (payload.title) {
        setTitle(payload.title);
      } else {
        setTitle(nextBoardId === "default" ? "Excalidraw" : nextBoardId);
      }
      if (typeof payload.revision === "number") {
        revisionRef.current = payload.revision;
      }

      const normalized = normalizeElements(
        payload.elements || [],
        excalidrawModRef.current?.convertToExcalidrawElements
      );
      const bg = payload.appState?.viewBackgroundColor || "#ffffff";
      const nextSig = computeSignature(normalized, bg);
      const sceneUnchanged =
        initializedRef.current &&
        !isDraftRef.current &&
        nextSig === lastSavedSigRef.current;
      lastSavedSigRef.current = nextSig;
      initializedRef.current = true;
      setReadyForToolbar(true);

      const api = apiRef.current;
      if (!api) {
        suppressUntilRef.current = Date.now() + 1000;
        setInitialData({
          elements: normalized,
          appState: { viewBackgroundColor: bg },
          scrollToContent: true,
        });
      } else if (!sceneUnchanged) {
        suppressUntilRef.current = Date.now() + 1000;
        api.updateScene({
          elements: normalized,
          appState: {
            viewBackgroundColor: bg,
            ...(switchedBoard
              ? { selectedElementIds: {}, selectedGroupIds: {} }
              : {}),
          },
          captureUpdate: excalidrawModRef.current?.CaptureUpdateAction?.NEVER,
        });
        if (switchedBoard) {
          try {
            api.history?.clear?.();
          } catch {}
        }
        if (normalized.length > 0) {
          setTimeout(() => {
            try {
              api.scrollToContent(api.getSceneElements(), {
                fitToContent: true,
                animate: false,
              });
            } catch {}
          }, 100);
        }
      }
    },
    [applyDraftToCanvas, syncScopeMeta, updateBoardsList]
  );

  const fetchBoardFromServer = useCallback(
    async (
      targetBoardId?: string,
      opts: {
        scopeDir?: string;
        filePath?: string;
        silentIfSame?: boolean;
        setActive?: boolean;
        setActiveScope?: boolean;
        source?: "ai" | "init";
      } = {}
    ) => {
      const {
        scopeDir: requestedScopeDir,
        filePath: requestedFilePath,
        silentIfSame = false,
        setActive = false,
        setActiveScope = false,
        source,
      } = opts;
      const app = appRef.current;
      if (!app) return;
      const seq = ++requestSeqRef.current;
      try {
        const args: Record<string, any> = {};
        if (requestedScopeDir) args.scope_dir = requestedScopeDir;
        if (requestedFilePath) args.file_path = requestedFilePath;
        if (targetBoardId) args.board_id = targetBoardId;
        if (setActive && (targetBoardId || requestedFilePath)) {
          args.set_active = true;
        }
        if (setActiveScope && requestedScopeDir) {
          args.set_active_scope = true;
        }

        const res: any = await app.callServerTool({
          name: "get_board_state",
          arguments: args,
        });
        if (seq !== requestSeqRef.current) return;
        if (silentIfSame && (isSavingRef.current || saveTimerRef.current)) {
          return;
        }

        const sc = res?.structuredContent as BoardPayload | undefined;
        if (!sc) {
          if (!initializedRef.current) {
            applyDraftToCanvas();
          }
          return;
        }

        syncScopeMeta(sc);
        if (Array.isArray(sc.boards)) {
          updateBoardsList(sc.boards);
        }

        // Explicit New draft response (no board_id/file_path selected in scope) -> enter New draft mode
        if (
          !silentIfSame &&
          !targetBoardId &&
          !requestedFilePath &&
          !sc.file_path &&
          !sc.board_id &&
          getActiveElements(sc.elements).length === 0
        ) {
          applyDraftToCanvas(sc);
          return;
        }

        if (silentIfSame) {
          const activeFile = sc.active_file_path || "";
          const activeScope = sc.active_scope_dir || "";
          const aiSwitchedFile =
            Boolean(activeFile) &&
            activeFile !== lastSeenActiveFileRef.current &&
            activeFile !== (filePathRef.current || "");
          const aiSwitchedScopeToNew =
            Boolean(activeScope) &&
            !activeFile &&
            activeScope !== lastSeenActiveScopeRef.current &&
            activeScope !== scopeDirRef.current;

          if (aiSwitchedFile) {
            lastSeenActiveFileRef.current = activeFile;
            if (activeScope) lastSeenActiveScopeRef.current = activeScope;
            await fetchBoardFromServer(undefined, {
              scopeDir: activeScope || undefined,
              filePath: activeFile,
              silentIfSame: false,
              setActive: false,
              source: "ai",
            });
            return;
          }

          if (aiSwitchedScopeToNew) {
            lastSeenActiveScopeRef.current = activeScope;
            lastSeenActiveFileRef.current = "";
            await fetchBoardFromServer(undefined, {
              scopeDir: activeScope,
              silentIfSame: false,
              setActive: false,
              source: "ai",
            });
            return;
          }

          if (activeFile) {
            lastSeenActiveFileRef.current = activeFile;
          }
          if (activeScope) {
            lastSeenActiveScopeRef.current = activeScope;
          }

          // While in New draft mode and no AI switch occurred, keep empty draft untouched
          if (isDraftRef.current) {
            return;
          }

          const sameFile =
            sc.file_path && filePathRef.current
              ? sc.file_path === filePathRef.current
              : sc.board_id === boardIdRef.current;
          if (sameFile && (sc.revision ?? 0) <= revisionRef.current) {
            return;
          }
        }

        if (Array.isArray(sc.elements)) {
          applyPayloadToCanvas(sc, source || (silentIfSame ? "ai" : "init"));
          if ((setActive || setActiveScope) && canUpdateContextRef.current && sc.file_path) {
            try {
              const ctxText = buildModelContextText({
                boardId: sc.board_id || boardIdRef.current,
                title: sc.title || sc.board_id || boardIdRef.current,
                filePath: sc.file_path,
                revision: sc.revision ?? 0,
                count: getActiveElements(sc.elements).length,
                summary: sc.summary,
                smartDiff: sc.smart_diff,
              });
              await app.updateModelContext({
                content: [{ type: "text", text: ctxText }],
              });
            } catch {}
          }
        }
      } catch {
        if (!initializedRef.current) {
          applyDraftToCanvas();
        }
      }
    },
    [applyDraftToCanvas, applyPayloadToCanvas, syncScopeMeta, updateBoardsList]
  );

  // Connect MCP App SDK
  useEffect(() => {
    let mounted = true;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const app = new App({ name: "ExcalidrawBoard", version: "1.2.0" }, {});
    appRef.current = app;

    app.ontoolresult = (result: any) => {
      if (!mounted) return;
      const sc = result?.structuredContent as BoardPayload | undefined;
      if (!sc || sc.blocked_cross_scope) return;
      receivedToolResultRef.current = true;
      requestSeqRef.current++;
      if (sc.needs_scope_pick) {
        syncScopeMeta(sc);
        if (Array.isArray(sc.boards)) {
          updateBoardsList(sc.boards);
        }
        if (sc.active_file_path !== undefined) {
          lastSeenActiveFileRef.current = sc.active_file_path || "";
        }
        if (sc.active_scope_dir) {
          lastSeenActiveScopeRef.current = sc.active_scope_dir;
        }
        needsScopePickRef.current = true;
        setNeedsScopePick(true);
        setReadyForToolbar(false);
        return;
      }
      if (Array.isArray(sc.elements)) {
        needsScopePickRef.current = false;
        setNeedsScopePick(false);
        applyPayloadToCanvas(sc, "ai");
      }
    };

    app.onhostcontextchanged = (ctx: any) => {
      if (!mounted || !ctx) return;
      if (ctx.theme) {
        applyDocumentTheme(ctx.theme);
        setHostTheme(ctx.theme === "dark" ? "dark" : "light");
      }
      if (ctx.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
    };

    (async () => {
      try {
        await app.connect();
        if (!mounted) return;

        const ctx: any = app.getHostContext();
        if (ctx?.theme) {
          applyDocumentTheme(ctx.theme);
          setHostTheme(ctx.theme === "dark" ? "dark" : "light");
        }
        if (ctx?.styles?.variables) {
          applyHostStyleVariables(ctx.styles.variables);
        }

        const caps: any = app.getHostCapabilities();
        setCanMessage(Boolean(caps?.message));
        canUpdateContextRef.current = Boolean(caps?.updateModelContext);

        // Preload local chunked Excalidraw core in parallel via app-only MCP tool
        loadLocalExcalidraw(app)
          .then((mod) => {
            if (!mounted) return;
            excalidrawModRef.current = mod;
            setExcalidrawMod(mod);
          })
          .catch((err: any) => {
            if (!mounted) return;
            setVendorError(err?.message || "Failed to load local Excalidraw bundle");
          });

        // Give host ontoolresult a brief window before falling back to get_board_state
        if (!receivedToolResultRef.current) {
          await new Promise((r) => setTimeout(r, 60));
        }
        if (mounted && !receivedToolResultRef.current) {
          await fetchBoardFromServer(undefined, { silentIfSame: false });
        }

        // Light poll every 2.5s on the currently viewed board & scope (follows AI switches/renames)
        pollTimer = setInterval(() => {
          if (!mounted || !initializedRef.current || needsScopePickRef.current) return;
          if (isSavingRef.current || saveTimerRef.current) return;
          if (Date.now() < suppressUntilRef.current) return;
          if (isDraftRef.current) {
            fetchBoardFromServer(undefined, {
              scopeDir: scopeDirRef.current || undefined,
              silentIfSame: true,
            });
          } else {
            fetchBoardFromServer(boardIdRef.current || undefined, {
              scopeDir: scopeDirRef.current || undefined,
              filePath: filePathRef.current || undefined,
              silentIfSame: true,
            });
          }
        }, 2500);
      } catch {
        if (!mounted) return;
        applyDraftToCanvas();
      }
    })();

    return () => {
      mounted = false;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [applyDraftToCanvas, applyPayloadToCanvas, fetchBoardFromServer, syncScopeMeta, updateBoardsList]);

  const persistToServer = useCallback(
    async (elements: readonly any[], appState: any) => {
      const app = appRef.current;
      if (!app || !initializedRef.current) return;
      const active = getActiveElements(elements);
      const bg = appState?.viewBackgroundColor || "#ffffff";

      // Draft invariant: an empty New canvas never materializes into a board instance
      if (isDraftRef.current && active.length === 0) {
        return;
      }

      let targetBoardId = boardIdRef.current;
      let targetFilePath = filePathRef.current;
      let explicitTitle: string | undefined;

      if (isDraftRef.current) {
        const allocated = allocateUntitledBoardName(boardsRef.current);
        targetBoardId = allocated;
        targetFilePath = null;
        explicitTitle = allocated;

        // Flip out of draft synchronously so concurrent edits target the same board instance
        isDraftRef.current = false;
        boardIdRef.current = allocated;
        filePathRef.current = null;
        revisionRef.current = 0;
        setIsDraft(false);
        setDraftHasElements(false);
        setBoardId(allocated);
        setTitle(allocated);

        const optimistic: BoardSummary = {
          board_id: allocated,
          title: allocated,
          revision: 1,
          element_count: active.length,
        };
        updateBoardsList([
          optimistic,
          ...boardsRef.current.filter((b) => b.board_id !== allocated),
        ]);
      }

      isSavingRef.current = true;
      try {
        const saveArgs: Record<string, any> = {
          elements: active,
          app_state: { viewBackgroundColor: bg },
        };
        if (scopeDirRef.current) {
          saveArgs.scope_dir = scopeDirRef.current;
        }
        if (targetFilePath) {
          saveArgs.file_path = targetFilePath;
        } else if (targetBoardId && targetBoardId !== NEW_BOARD_ID) {
          saveArgs.board_id = targetBoardId;
        }
        if (explicitTitle) {
          saveArgs.title = explicitTitle;
        }

        const res: any = await app.callServerTool({
          name: "save_board_state",
          arguments: saveArgs,
        });
        const sc = res?.structuredContent as BoardPayload | undefined;
        const rev = sc?.revision ?? revisionRef.current + 1;
        revisionRef.current = rev;
        if (sc) {
          syncScopeMeta(sc);
        }
        if (sc?.board_id) {
          boardIdRef.current = sc.board_id;
          setBoardId(sc.board_id);
        }
        if (sc?.file_path) {
          filePathRef.current = sc.file_path;
          lastSeenActiveFileRef.current = sc.file_path;
        }
        if (sc?.title) {
          setTitle(sc.title);
        }
        if (Array.isArray(sc?.boards)) {
          updateBoardsList(sc.boards);
        }

        if (canUpdateContextRef.current) {
          try {
            const ctxText = buildModelContextText({
              boardId: boardIdRef.current,
              title: sc?.title || boardIdRef.current,
              filePath: filePathRef.current,
              revision: rev,
              count: sc?.count ?? active.length,
              summary: sc?.summary,
              smartDiff: sc?.smart_diff,
            });
            await app.updateModelContext({
              content: [{ type: "text", text: ctxText }],
            });
          } catch {}
        }
      } catch {
        // Keep editing uninterrupted; next change or manual trigger will retry
      } finally {
        isSavingRef.current = false;
      }
    },
    [syncScopeMeta, updateBoardsList]
  );

  const handleChange = useCallback(
    (elements: readonly any[], appState: any) => {
      if (!initializedRef.current) return;

      const active = getActiveElements(elements);
      const bg = appState?.viewBackgroundColor || "#ffffff";

      if (isDraftRef.current) {
        if (active.length === 0) {
          setDraftHasElements(false);
          if (saveTimerRef.current) {
            clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
          }
          lastSavedSigRef.current = computeSignature([], bg);
          return;
        }

        setDraftHasElements(true);
        const sig = computeSignature(active, bg);
        if (sig === lastSavedSigRef.current) return;
        lastSavedSigRef.current = sig;

        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        const snapshotElements = active.map((el) => ({ ...el }));
        const snapshotState = { viewBackgroundColor: bg };
        saveTimerRef.current = setTimeout(() => {
          saveTimerRef.current = null;
          persistToServer(snapshotElements, snapshotState);
        }, 450);
        return;
      }

      if (Date.now() < suppressUntilRef.current) return;

      const sig = computeSignature(active, bg);
      if (sig === lastSavedSigRef.current) return;

      lastSavedSigRef.current = sig;

      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      const snapshotElements = active.map((el) => ({ ...el }));
      const snapshotState = { viewBackgroundColor: bg };
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        persistToServer(snapshotElements, snapshotState);
      }, 450);
    },
    [persistToServer]
  );

  const flushPendingChangesIfAny = useCallback(async () => {
    if (!saveTimerRef.current || !apiRef.current) return;
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    const elements = apiRef.current.getSceneElements();
    if (isDraftRef.current && getActiveElements(elements).length === 0) {
      return;
    }
    await persistToServer(elements, apiRef.current.getAppState());
  }, [persistToServer]);

  const handleSelectNew = useCallback(async () => {
    if (isDraftRef.current) {
      return;
    }
    await flushPendingChangesIfAny();
    requestSeqRef.current++;
    applyDraftToCanvas();
  }, [applyDraftToCanvas, flushPendingChangesIfAny]);

  const handleSelectBoard = useCallback(
    async (nextId: string) => {
      if (!nextId) return;
      if (!isDraftRef.current && nextId === boardIdRef.current) return;
      await flushPendingChangesIfAny();
      await fetchBoardFromServer(nextId, {
        scopeDir: scopeDirRef.current || undefined,
        silentIfSame: false,
        setActive: true,
      });
    },
    [fetchBoardFromServer, flushPendingChangesIfAny]
  );

  const handleSelectScope = useCallback(
    async (nextScopeDir: string) => {
      if (!nextScopeDir) return;
      if (!needsScopePickRef.current && nextScopeDir === scopeDirRef.current) return;
      await flushPendingChangesIfAny();
      needsScopePickRef.current = false;
      setNeedsScopePick(false);
      await fetchBoardFromServer(undefined, {
        scopeDir: nextScopeDir,
        silentIfSame: false,
        setActiveScope: true,
      });
    },
    [fetchBoardFromServer, flushPendingChangesIfAny]
  );

  const handleFitView = () => {
    const api = apiRef.current;
    if (!api) return;
    const els = api.getSceneElements();
    if (els?.length) {
      api.scrollToContent(els, { fitToContent: true, animate: true });
    }
  };

  const handleAskAI = async () => {
    const app = appRef.current;
    if (!app) return;
    await flushPendingChangesIfAny();
    if (isDraftRef.current) return;
    if (canMessage) {
      try {
        const pathHint = filePathRef.current
          ? `, file_path: "${filePathRef.current}"`
          : "";
        await app.sendMessage({
          role: "user",
          content: [
            {
              type: "text",
              text: `I just updated the Excalidraw board (board_id: "${boardIdRef.current}"${pathHint}). Please call read_board to inspect the latest changes.`,
            },
          ],
        });
      } catch {}
    }
  };

  const askAIDisabled = isDraft && !draftHasElements;

  const resolvedInitialData = useMemo(() => {
    if (!initialData || !excalidrawMod) return null;
    const normalized = normalizeElements(
      initialData.elements,
      excalidrawMod.convertToExcalidrawElements
    );
    lastSavedSigRef.current = computeSignature(
      normalized,
      initialData.appState?.viewBackgroundColor
    );
    return { ...initialData, elements: normalized };
  }, [initialData, excalidrawMod]);

  const ExcalidrawComponent = excalidrawMod?.Excalidraw;

  if (needsScopePick) {
    return (
      <div className="board-shell" data-theme={hostTheme}>
        <ScopePickerOverlay scopes={scopes} onChooseScope={handleSelectScope} />
      </div>
    );
  }

  if (!readyForToolbar) {
    return (
      <div className="board-shell" data-theme={hostTheme}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            height: "100%",
            fontSize: 13,
            color: "var(--color-text-secondary, #64748b)",
          }}
        >
          Loading...
        </div>
      </div>
    );
  }

  return (
    <div className="board-shell" data-theme={hostTheme}>
      <div className="board-toolbar">
        <div className="board-left">
          <BoardPicker
            boards={boards}
            selectedBoardId={boardId}
            selectedTitle={title}
            isDraft={isDraft}
            theme={hostTheme}
            scopeDir={scopeDir}
            scopeLabel={scopeLabel}
            scopes={scopes}
            onSelectNew={handleSelectNew}
            onSelectBoard={handleSelectBoard}
            onSelectScope={handleSelectScope}
          />
        </div>
        <div className="board-right">
          <button className="tb-btn" onClick={handleFitView} title="Fit to content">
            Fit
          </button>
          {canMessage && (
            <button
              className="tb-btn primary"
              onClick={handleAskAI}
              disabled={askAIDisabled}
              title={
                askAIDisabled
                  ? "Draw something first to ask AI"
                  : "Ask AI to read the board"
              }
            >
              Ask AI
            </button>
          )}
        </div>
      </div>
      <div className="board-canvas">
        {ExcalidrawComponent && resolvedInitialData ? (
          <ExcalidrawComponent
            excalidrawAPI={(api: any) => {
              apiRef.current = api;
            }}
            initialData={resolvedInitialData}
            theme={hostTheme}
            langCode="en"
            onChange={handleChange}
            UIOptions={{
              canvasActions: {
                loadScene: true,
                saveToActiveFile: false,
                export: { saveFileToDisk: true },
              },
            }}
          />
        ) : (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              height: "100%",
              padding: "0 20px",
              textAlign: "center",
              fontSize: 13,
              color: vendorError
                ? "#dc2626"
                : "var(--color-text-secondary, #64748b)",
            }}
          >
            {vendorError || "Loading canvas..."}
          </div>
        )}
      </div>
    </div>
  );
}
