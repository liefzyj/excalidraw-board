/**
 * Pure semantic summarization and content-first diff utilities for Excalidraw scenes.
 * Focuses on content changes (added, removed, text, arrow bindings, style) while
 * suppressing minor layout jitter into a compact footnote.
 */

const LAYOUT_MOVE_THRESHOLD_PX = 8;
const LAYOUT_ANGLE_THRESHOLD_RAD = 0.05;

export function filterActiveElements(elements) {
  if (!Array.isArray(elements)) return [];
  return elements.filter((el) => el && !el.isDeleted);
}

function buildSceneIndex(elements) {
  const active = filterActiveElements(elements);
  const byId = new Map();
  const textByContainer = new Map();

  for (const el of active) {
    if (el.id) byId.set(el.id, el);
    if (el.type === "text" && el.containerId) {
      const text = String(el.text || "").trim();
      const prev = textByContainer.get(el.containerId);
      textByContainer.set(
        el.containerId,
        prev ? (text ? `${prev} / ${text}` : prev) : text
      );
    }
  }

  const getLabel = (el) => {
    if (!el) return "";
    if (el.label?.text) return String(el.label.text).trim();
    if (el.type === "text") return String(el.text || "").trim();
    if (el.id && textByContainer.has(el.id)) return textByContainer.get(el.id);
    if (el.name) return String(el.name).trim();
    return "";
  };

  // Top-level semantic entities (bound text is folded into its parent container when parent exists)
  const entities = new Map();
  for (const el of active) {
    if (el.type === "text" && el.containerId && byId.has(el.containerId)) {
      continue;
    }
    if (el.id) {
      entities.set(el.id, el);
    }
  }

  return { active, byId, textByContainer, getLabel, entities };
}

function formatLabelInline(label) {
  if (!label) return "";
  return label.replace(/\s*\n\s*/g, " / ").trim();
}

function describeEndpoint(binding, fallbackPoint, index) {
  const targetId = binding?.elementId;
  if (targetId) {
    const targetEl = index.byId.get(targetId);
    if (targetEl) {
      const lbl = formatLabelInline(index.getLabel(targetEl));
      return `${targetEl.type}${lbl ? `("${lbl}")` : ""}[${targetId}]`;
    }
    return `[${targetId}]`;
  }
  return fallbackPoint || "未绑定";
}

function describeEntityShort(el, index) {
  const lbl = formatLabelInline(index.getLabel(el));
  if (el.type === "arrow") {
    const fromDesc = describeEndpoint(
      el.startBinding,
      `起点(${Math.round(el.x ?? 0)},${Math.round(el.y ?? 0)})`,
      index
    );
    const toDesc = describeEndpoint(el.endBinding, "终点", index);
    const lblPart = lbl ? ` "${lbl}"` : "";
    return `arrow[${el.id || "?"}]: ${fromDesc} --${lblPart}--> ${toDesc}`;
  }
  const colorParts = [];
  if (el.backgroundColor && el.backgroundColor !== "transparent") {
    colorParts.push(`bg=${el.backgroundColor}`);
  }
  if (el.strokeColor && el.strokeColor !== "#1e1e1e") {
    colorParts.push(`stroke=${el.strokeColor}`);
  }
  const styleSuffix = colorParts.length ? ` (${colorParts.join(", ")})` : "";
  return `${el.type}${lbl ? `("${lbl}")` : ""}[${el.id || "?"}]${styleSuffix}`;
}

export function summarizeElements(elements) {
  const index = buildSceneIndex(elements);
  const { active, getLabel } = index;
  if (active.length === 0) {
    return "画板当前为空（0 个元素）。";
  }

  const shapes = [];
  const arrows = [];
  const texts = [];

  for (const el of active) {
    if (el.type === "text" && el.containerId && index.byId.has(el.containerId)) {
      continue;
    }
    const pos = `(${Math.round(el.x ?? 0)}, ${Math.round(el.y ?? 0)}, ${Math.round(el.width ?? 0)}x${Math.round(el.height ?? 0)})`;
    const lbl = formatLabelInline(getLabel(el));
    const labelStr = lbl ? ` "${lbl}"` : "";

    if (el.type === "arrow") {
      const fromDesc = describeEndpoint(
        el.startBinding,
        `起点(${Math.round(el.x ?? 0)},${Math.round(el.y ?? 0)})`,
        index
      );
      const toDesc = describeEndpoint(el.endBinding, "终点", index);
      arrows.push(`- arrow[${el.id || "?"}]: ${fromDesc} --${labelStr}--> ${toDesc}`);
    } else if (el.type === "text") {
      texts.push(`- text[${el.id || "?"}]${labelStr} @${pos}`);
    } else {
      const color =
        el.backgroundColor && el.backgroundColor !== "transparent"
          ? ` bg=${el.backgroundColor}`
          : "";
      const stroke = el.strokeColor ? ` stroke=${el.strokeColor}` : "";
      const pts =
        (el.type === "line" || el.type === "freedraw") && Array.isArray(el.points)
          ? ` points=${el.points.length}`
          : "";
      shapes.push(`- ${el.type}[${el.id || "?"}]${labelStr} @${pos}${color}${stroke}${pts}`);
    }
  }

  const lines = [
    `共 ${active.length} 个有效元素（图形 ${shapes.length}、连线 ${arrows.length}、独立文字 ${texts.length}）：`,
  ];
  if (shapes.length) {
    lines.push("", "【图形/模块】", ...shapes);
  }
  if (arrows.length) {
    lines.push("", "【箭头/连线关系】", ...arrows);
  }
  if (texts.length) {
    lines.push("", "【独立文字】", ...texts);
  }
  return lines.join("\n");
}

/**
 * Compute a content-focused semantic diff between a baseline snapshot and current elements.
 */
export function computeSemanticDiff(prevElements, currElements) {
  const prevIdx = buildSceneIndex(prevElements);
  const currIdx = buildSceneIndex(currElements);

  const added = [];
  const removed = [];
  const textChanged = [];
  const bindingChanged = [];
  const styleChanged = [];
  let layoutOnlyCount = 0;

  // 1. Added & Modified
  for (const [id, currEl] of currIdx.entities.entries()) {
    const prevEl = prevIdx.entities.get(id);
    if (!prevEl) {
      added.push(describeEntityShort(currEl, currIdx));
      continue;
    }

    let hasContentChange = false;

    // Text / label change (covers standalone text and bound container text)
    const prevLabel = formatLabelInline(prevIdx.getLabel(prevEl));
    const currLabel = formatLabelInline(currIdx.getLabel(currEl));
    if (prevLabel !== currLabel) {
      hasContentChange = true;
      textChanged.push(
        `${currEl.type}[${id}] ${prevLabel ? `"${prevLabel}"` : "(空)"} -> ${
          currLabel ? `"${currLabel}"` : "(已清空)"
        }`
      );
    }

    // Arrow binding change
    if (currEl.type === "arrow" || prevEl.type === "arrow") {
      const prevStart = prevEl.startBinding?.elementId || null;
      const currStart = currEl.startBinding?.elementId || null;
      const prevEnd = prevEl.endBinding?.elementId || null;
      const currEnd = currEl.endBinding?.elementId || null;
      if (prevStart !== currStart || prevEnd !== currEnd) {
        hasContentChange = true;
        const parts = [];
        if (prevStart !== currStart) {
          parts.push(
            `起点从 ${describeEndpoint(prevEl.startBinding, "未绑定", prevIdx)} 改为 ${describeEndpoint(
              currEl.startBinding,
              "未绑定",
              currIdx
            )}`
          );
        }
        if (prevEnd !== currEnd) {
          parts.push(
            `终点从 ${describeEndpoint(prevEl.endBinding, "未绑定", prevIdx)} 改为 ${describeEndpoint(
              currEl.endBinding,
              "未绑定",
              currIdx
            )}`
          );
        }
        bindingChanged.push(`arrow[${id}]: ${parts.join("；")}`);
      }
    }

    // Style / type change
    const styleDiffs = [];
    if (prevEl.type !== currEl.type) {
      styleDiffs.push(`类型 ${prevEl.type} -> ${currEl.type}`);
    }
    const prevBg = prevEl.backgroundColor || "transparent";
    const currBg = currEl.backgroundColor || "transparent";
    if (prevBg !== currBg) {
      styleDiffs.push(`填充 ${prevBg} -> ${currBg}`);
    }
    const prevStroke = prevEl.strokeColor || "#1e1e1e";
    const currStroke = currEl.strokeColor || "#1e1e1e";
    if (prevStroke !== currStroke) {
      styleDiffs.push(`描边 ${prevStroke} -> ${currStroke}`);
    }
    const prevStrokeStyle = prevEl.strokeStyle || "solid";
    const currStrokeStyle = currEl.strokeStyle || "solid";
    if (prevStrokeStyle !== currStrokeStyle) {
      styleDiffs.push(`线型 ${prevStrokeStyle} -> ${currStrokeStyle}`);
    }
    if (styleDiffs.length > 0) {
      hasContentChange = true;
      const lbl = currLabel ? `("${currLabel}")` : "";
      styleChanged.push(`${currEl.type}${lbl}[${id}]: ${styleDiffs.join("，")}`);
    }

    // Pure layout adjustment check (only counted when content did not change)
    if (!hasContentChange) {
      const dx = Math.abs((currEl.x ?? 0) - (prevEl.x ?? 0));
      const dy = Math.abs((currEl.y ?? 0) - (prevEl.y ?? 0));
      const dw = Math.abs((currEl.width ?? 0) - (prevEl.width ?? 0));
      const dh = Math.abs((currEl.height ?? 0) - (prevEl.height ?? 0));
      const da = Math.abs((currEl.angle ?? 0) - (prevEl.angle ?? 0));
      if (
        dx >= LAYOUT_MOVE_THRESHOLD_PX ||
        dy >= LAYOUT_MOVE_THRESHOLD_PX ||
        dw >= LAYOUT_MOVE_THRESHOLD_PX ||
        dh >= LAYOUT_MOVE_THRESHOLD_PX ||
        da >= LAYOUT_ANGLE_THRESHOLD_RAD
      ) {
        layoutOnlyCount += 1;
      }
    }
  }

  // 2. Removed
  for (const [id, prevEl] of prevIdx.entities.entries()) {
    if (!currIdx.entities.has(id)) {
      removed.push(describeEntityShort(prevEl, prevIdx));
    }
  }

  const hasContentChanges =
    added.length > 0 ||
    removed.length > 0 ||
    textChanged.length > 0 ||
    bindingChanged.length > 0 ||
    styleChanged.length > 0;

  return {
    added,
    removed,
    textChanged,
    bindingChanged,
    styleChanged,
    layoutOnlyCount,
    hasContentChanges,
    hasAnyChange: hasContentChanges || layoutOnlyCount > 0,
  };
}

export function formatDiffBlock(diff, baseRevision) {
  const header = `【本次内容变化 (相对上次 r${baseRevision})】`;
  if (!diff.hasAnyChange) {
    return `${header}\n- 无新增变化。`;
  }

  const lines = [header];
  for (const item of diff.added) {
    lines.push(`- 新增: ${item}`);
  }
  for (const item of diff.removed) {
    lines.push(`- 删除: ${item}`);
  }
  for (const item of diff.textChanged) {
    lines.push(`- 改文字: ${item}`);
  }
  for (const item of diff.bindingChanged) {
    lines.push(`- 改连线: ${item}`);
  }
  for (const item of diff.styleChanged) {
    lines.push(`- 改样式: ${item}`);
  }
  if (diff.layoutOnlyCount > 0) {
    if (diff.hasContentChanges) {
      lines.push(
        `- （另有 ${diff.layoutOnlyCount} 个元素仅调整了位置/尺寸，内容未变）`
      );
    } else {
      lines.push(
        `- 内容未变（仅 ${diff.layoutOnlyCount} 个元素调整了位置/尺寸，详见下方完整结构摘要）`
      );
    }
  }
  return lines.join("\n");
}
