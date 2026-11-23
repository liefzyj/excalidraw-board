---
name: excalidraw-board
description: >-
  Collaborate on interactive Excalidraw diagrams (wireframes, flowcharts, and
  module Input/Output contract diagrams) in Antigravity's side pane using the
  excalidraw-board MCP App. Use whenever the user asks to draw, review, or
  collaboratively edit diagrams on the side-pane Excalidraw whiteboard.
---

# Excalidraw Bidirectional Whiteboard

This plugin provides a persistent, bidirectional Excalidraw MCP App mounted in
Antigravity's side pane (`aux_pane`) with full human <-> AI read/write sync.

## Storage & Scope Convention

- **Project conversations**: Always pass `workspace_dir` (the active project root
  absolute path) to `open_board`, `read_board`, and `list_boards`. Diagrams are
  stored cleanly as `<workspace_dir>/.excalidraw/<name>.excalidraw` with no
  extra metadata files inside the project folder.
- **Non-project conversations**: Pass `scope: "global"` to `open_board` (and omit
  `workspace_dir` on `read_board`/`list_boards`). Diagrams are stored in the
  neutral global folder `~/Documents/Excalidraw/<name>.excalidraw` (accessible
  by the user and any agent), without triggering the manual-open project picker.
- **Default landing on `New`**: Opening the whiteboard without specifying a
  `board_id` or `file_path` lands on `New` (empty draft) in the current project
  scope (or Global `New` when no `workspace_dir` is passed).
- **Filename = Board Title**: Renaming a board via `open_board(..., title="...")`
  renames the `.excalidraw` file in place on disk while preserving Diff history.

## Tools

- `open_board`: Opens, creates, renames, or updates the whiteboard in the side
  pane. Pass `workspace_dir` when inside a project. Pass `elements` (skeleton
  elements with `label: { text }` or full Excalidraw v2 elements) with
  `mode: "replace"` or `"append"`, or call with `mode: "open"` to open or rename
  (`title`) an existing board without losing user edits.
- `read_board`: **Always call this first** whenever the user says they edited,
  moved, renamed, or added anything on the whiteboard. Pass `workspace_dir` when
  inside a project, and pass `file_path` if reading a specific file (including
  cross-scope files). By default (`smartDiff` enabled), returns a **content-focused
  semantic diff** since the last AI checkpoint plus a **complete lightweight
  structure summary** (with compact raw JSON auto-included for `<= 25` elements;
  for larger boards pass `include_raw: true` or `element_ids: [...]` when exact
  geometry is needed). Pass `since_revision` to diff against an earlier checkpoint
  across multiple conversations.
- `list_boards`: Lists saved `.excalidraw` boards in `workspace_dir` (or the
  global folder when omitted).

## Collaboration Rules

1. **Always pass `workspace_dir` in project chats**: Never omit `workspace_dir`
   when working inside a project workspace, so boards land in
   `<workspace_dir>/.excalidraw/` rather than the global folder.
2. **Cross-scope read freely, confirm before writing**:
   - You may freely read any `.excalidraw` file outside the current scope via
     `read_board(workspace_dir=..., file_path=...)`.
   - Before modifying or renaming a board that lies **outside** the current
     conversation's scope (e.g., editing a global or Project B diagram from
     Project A, or editing a project diagram from a non-project chat), you
     **MUST ask the user** whether to:
     1. Edit the original file in place (`cross_scope_action: "edit_in_place"`), or
     2. Copy it into the current scope and edit the copy (`cross_scope_action: "copy_to_workspace"`).
   - Never bypass this confirmation; the server also blocks unconfirmed cross-scope
     writes.
3. **Read before editing after user changes**: Never overwrite a board after the
   user has manually edited it without calling `read_board` first. Preserve the
   user's existing elements and IDs when making incremental edits.
4. **Always rename `untitled` boards on sight**: Whenever you read or see a board
   whose `title` starts with `untitled` (e.g., `untitled-261123-1125`) —
   **even if you are only viewing/reviewing it and NOT editing the canvas** — you
   **MUST** rename it to a concise, task-appropriate `title` matching its content
   via `open_board` (`mode: "open"` if not editing elements, or alongside `elements`
   if also editing). Because renaming modifies the file on disk, if the `untitled`
   board is **cross-scope**, follow Rule 2 and ask the user first whether to rename
   in place (`edit_in_place`) or copy into the current scope (`copy_to_workspace`).
5. **Keep diagrams clean and legible**:
   - Use soft pastel fills (`#a5d8ff` inputs/blue, `#b2f2bb` outputs/green,
     `#fff3bf` decisions/yellow, `#d0bfff` processing/purple, `#ffd8a8` external/orange)
     with dark text (`#1e1e1e`) and generous spacing (60–100px gaps).
   - For **module I/O diagrams**, represent each module as a box showing its
     name, Input, and Output clearly, and connect arrows with `startBinding` and
     `endBinding` referencing element IDs.
   - Avoid emoji inside Excalidraw text elements (Excalifont renders text cleanest
     without emoji).
