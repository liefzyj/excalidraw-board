import React from "react";
import type { BoardSummary } from "../utils/boardNaming";
import { SheetDropdown } from "./SheetDropdown";

export interface ScopeSummary {
  scope_dir: string;
  workspace_dir: string | null;
  label: string;
  is_global: boolean;
}

interface BoardPickerProps {
  boards: readonly BoardSummary[];
  selectedBoardId: string;
  selectedTitle: string;
  isDraft: boolean;
  theme: "light" | "dark";
  scopeDir: string;
  scopeLabel: string;
  scopes: readonly ScopeSummary[];
  onSelectNew: () => void;
  onSelectBoard: (boardId: string) => void;
  onSelectScope: (scopeDir: string) => void;
}

export function BoardPicker({
  boards,
  selectedBoardId,
  selectedTitle,
  isDraft,
  theme,
  scopeDir,
  scopeLabel,
  scopes,
  onSelectNew,
  onSelectBoard,
  onSelectScope,
}: BoardPickerProps) {
  const displayFileLabel = isDraft ? "New" : selectedTitle || "Excalidraw";
  const activeScopeObj = scopes.find((s) => s.scope_dir === scopeDir);
  const shortScopeName = activeScopeObj?.is_global
    ? "Global"
    : scopeLabel === "Global (Excalidraw)"
    ? "Global"
    : scopeLabel || "Global";

  const scopeOptions: readonly ScopeSummary[] =
    scopes.length > 0
      ? scopes
      : [
          {
            scope_dir: scopeDir || "global",
            workspace_dir: null,
            label: scopeLabel || "Global (Excalidraw)",
            is_global: true,
          },
        ];

  return (
    <div className="board-picker">
      <SheetDropdown
        label={shortScopeName}
        tooltip={scopeDir ? `${shortScopeName}\n${scopeDir}` : shortScopeName}
        theme={theme}
        triggerClassName="board-trigger--scope"
      >
        {({ closeMenu, handleItemPointerMove }) => (
          <div
            role="group"
            aria-label="Select project"
            className="board-sheet-list"
          >
            {scopeOptions.map((s) => {
              const selected = s.scope_dir === scopeDir || scopeOptions.length === 1;
              return (
                <button
                  key={s.scope_dir}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  className={`board-sheet-item${selected ? " is-selected" : ""}`}
                  title={s.workspace_dir || s.scope_dir}
                  onPointerMove={handleItemPointerMove}
                  onClick={(e) => {
                    const fromPointer = e.detail !== 0;
                    if (!selected) {
                      onSelectScope(s.scope_dir);
                    }
                    closeMenu(fromPointer);
                  }}
                >
                  <span className="board-sheet-label">{s.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </SheetDropdown>

      <span className="board-picker-slash" aria-hidden="true">
        /
      </span>

      <SheetDropdown
        label={displayFileLabel}
        tooltip={displayFileLabel}
        theme={theme}
        triggerClassName="board-trigger--file"
      >
        {({ closeMenu, handleItemPointerMove }) => (
          <>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={isDraft}
              className={`board-sheet-item board-sheet-item--new${
                isDraft ? " is-selected" : ""
              }`}
              onPointerMove={handleItemPointerMove}
              onClick={(e) => {
                const fromPointer = e.detail !== 0;
                onSelectNew();
                closeMenu(fromPointer);
              }}
            >
              <span className="board-sheet-label">New</span>
            </button>

            {boards.length > 0 && <hr className="board-sheet-sep" />}

            {boards.length > 0 && (
              <div
                role="group"
                aria-label="Saved boards"
                className="board-sheet-list"
              >
                {boards.map((b) => {
                  const selected = !isDraft && b.board_id === selectedBoardId;
                  return (
                    <button
                      key={b.board_id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      className={`board-sheet-item${
                        selected ? " is-selected" : ""
                      }`}
                      title={b.title}
                      onPointerMove={handleItemPointerMove}
                      onClick={(e) => {
                        const fromPointer = e.detail !== 0;
                        onSelectBoard(b.board_id);
                        closeMenu(fromPointer);
                      }}
                    >
                      <span className="board-sheet-label">{b.title}</span>
                      <span className="hint" aria-hidden="true">
                        {b.element_count}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </SheetDropdown>
    </div>
  );
}
