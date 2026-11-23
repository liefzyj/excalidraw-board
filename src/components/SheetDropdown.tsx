import React, { useCallback, useEffect, useId, useRef, useState } from "react";

export interface SheetDropdownRenderHelpers {
  closeMenu: (fromPointer: boolean) => void;
  handleItemPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => void;
}

interface SheetDropdownProps {
  label: string;
  tooltip: string;
  theme: "light" | "dark";
  triggerClassName?: string;
  sheetClassName?: string;
  children: (helpers: SheetDropdownRenderHelpers) => React.ReactNode;
}

export function SheetDropdown({
  label,
  tooltip,
  theme,
  triggerClassName = "",
  sheetClassName = "",
  children,
}: SheetDropdownProps) {
  const reactId = useId().replace(/:/g, "");
  const triggerId = `sheet-dd-trigger-${reactId}`;
  const menuId = `sheet-dd-menu-${reactId}`;

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const menuGroupRef = useRef<HTMLDivElement | null>(null);

  const [isOpen, setIsOpen] = useState(false);
  const pointerPressedRef = useRef(false);
  const enterOnOpenRef = useRef(false);

  const getEnabledItems = useCallback((): HTMLButtonElement[] => {
    const group = menuGroupRef.current;
    if (!group) return [];
    return Array.from(
      group.querySelectorAll<HTMLButtonElement>("button.board-sheet-item")
    ).filter(
      (btn) => !btn.disabled && btn.getAttribute("aria-disabled") !== "true"
    );
  }, []);

  const syncSheetBounds = useCallback(() => {
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    if (!trigger || !popover) return;

    const rect = trigger.getBoundingClientRect();
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const gap = 6;
    const margin = 10;

    // Limit height strictly within visible viewport space below (or above if flipped)
    const spaceBelow = viewportH - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;
    const useAbove = spaceBelow < 160 && spaceAbove > spaceBelow;
    const availableH = Math.max(120, Math.floor(useAbove ? spaceAbove : spaceBelow));
    popover.style.setProperty("--sheet-max-h", `${availableH}px`);

    // Manual coordinate fallback when CSS Anchor Positioning (position-area) is unavailable
    const supportsPositionArea =
      typeof CSS !== "undefined" && CSS.supports("position-area: block-end");
    if (!supportsPositionArea) {
      const sheetW = popover.offsetWidth || 248;
      const clampedLeft = Math.max(
        margin,
        Math.min(rect.left, viewportW - sheetW - margin)
      );
      popover.style.left = `${Math.round(clampedLeft)}px`;
      if (useAbove) {
        const sheetH = Math.min(popover.scrollHeight, availableH);
        popover.style.top = `${Math.max(margin, Math.round(rect.top - gap - sheetH))}px`;
      } else {
        popover.style.top = `${Math.round(rect.bottom + gap)}px`;
      }
    }
  }, []);

  const closeMenu = useCallback((fromPointer: boolean) => {
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    if (trigger) {
      try {
        (trigger as any).focus({ focusVisible: !fromPointer });
      } catch {
        trigger.focus();
      }
    }
    if (popover && popover.matches(":popover-open")) {
      try {
        popover.hidePopover();
      } catch {}
    }
  }, []);

  // Wire popover toggle lifecycle, implicit-anchor fallback, focusgroup fallback, and outside focusin
  useEffect(() => {
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    const group = menuGroupRef.current;
    if (!trigger || !popover || !group) return;

    // Explicit anchor-name fallback for engines with position-area but without showPopover({ source })
    const supportsPositionArea =
      typeof CSS !== "undefined" && CSS.supports("position-area: block-end");
    const supportsToggleSource =
      typeof ToggleEvent !== "undefined" && "source" in ToggleEvent.prototype;
    if (supportsPositionArea && !supportsToggleSource) {
      const anchorName = `--sheet-dd-${reactId}`;
      (trigger.style as any).anchorName = anchorName;
      (popover.style as any).positionAnchor = anchorName;
    }

    const handleToggle = (event: Event) => {
      const toggleEvent = event as ToggleEvent;
      const opening = toggleEvent.newState === "open";
      setIsOpen(opening);

      if (opening) {
        syncSheetBounds();
        if (enterOnOpenRef.current) {
          enterOnOpenRef.current = false;
          const items = getEnabledItems();
          items[0]?.focus({ preventScroll: true });
        } else {
          // Pointer open: keep focus on trigger without keyboard ring so ArrowDown still works
          try {
            (trigger as any).focus({ focusVisible: false });
          } catch {
            trigger.focus();
          }
        }
      } else {
        enterOnOpenRef.current = false;
      }
    };

    const handleResize = () => {
      if (popover.matches(":popover-open")) {
        syncSheetBounds();
      }
    };

    const handleOutsideFocus = (event: FocusEvent) => {
      if (!popover.matches(":popover-open")) return;
      const target = event.target as Node | null;
      if (target && !popover.contains(target) && !trigger.contains(target)) {
        try {
          popover.hidePopover();
        } catch {}
      }
    };

    popover.addEventListener("toggle", handleToggle);
    window.addEventListener("resize", handleResize);
    document.addEventListener("focusin", handleOutsideFocus);

    // Feature-detected fallback for browsers without native focusgroup
    const hasNativeFocusGroup = "focusGroup" in HTMLElement.prototype;
    let cleanupFocusGroup: (() => void) | undefined;
    if (!hasNativeFocusGroup) {
      group.setAttribute("role", "menu");
      const handleGroupKeyDown = (event: KeyboardEvent) => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          return;
        }
        const items = getEnabledItems();
        if (items.length === 0) return;
        const current = items.indexOf(
          document.activeElement as HTMLButtonElement
        );
        const nextIndex =
          event.key === "Home"
            ? 0
            : event.key === "End"
            ? items.length - 1
            : current < 0
            ? event.key === "ArrowUp"
              ? items.length - 1
              : 0
            : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) %
              items.length;
        event.preventDefault();
        event.stopImmediatePropagation();
        items[nextIndex].focus({ preventScroll: false });
      };
      group.addEventListener("keydown", handleGroupKeyDown, true);
      cleanupFocusGroup = () => {
        group.removeEventListener("keydown", handleGroupKeyDown, true);
      };
    }

    return () => {
      popover.removeEventListener("toggle", handleToggle);
      window.removeEventListener("resize", handleResize);
      document.removeEventListener("focusin", handleOutsideFocus);
      cleanupFocusGroup?.();
    };
  }, [getEnabledItems, reactId, syncSheetBounds]);

  const handleTriggerPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    pointerPressedRef.current = true;
  };

  const handleTriggerClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const fromPointer = pointerPressedRef.current && e.detail !== 0;
    pointerPressedRef.current = false;

    const popover = popoverRef.current;
    const trigger = triggerRef.current;
    if (!popover || !trigger) return;

    const hasInvokerCommands =
      "commandForElement" in HTMLButtonElement.prototype;

    if (hasInvokerCommands) {
      if (!fromPointer && !popover.matches(":popover-open")) {
        enterOnOpenRef.current = true;
      }
      return;
    }

    e.preventDefault();
    if (popover.matches(":popover-open")) {
      closeMenu(fromPointer);
    } else {
      enterOnOpenRef.current = !fromPointer;
      try {
        (popover as any).showPopover({ source: trigger });
      } catch {
        try {
          popover.showPopover();
        } catch {}
      }
    }
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const popover = popoverRef.current;
    if (!popover) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (popover.matches(":popover-open")) {
        getEnabledItems()[0]?.focus({ preventScroll: false });
      } else {
        enterOnOpenRef.current = true;
        triggerRef.current?.click();
      }
    } else if (e.key === "Escape" && popover.matches(":popover-open")) {
      e.preventDefault();
      closeMenu(false);
    }
  };

  const handlePopoverKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(false);
    } else if (e.key === "Tab") {
      try {
        popoverRef.current?.hidePopover();
      } catch {}
    } else if (e.key === "Home" || e.key === "End") {
      const items = getEnabledItems();
      if (items.length > 0) {
        e.preventDefault();
        const idx = e.key === "Home" ? 0 : items.length - 1;
        items[idx].focus({ preventScroll: false });
      }
    }
  };

  const handleItemPointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const item = e.currentTarget;
      if (document.activeElement !== item) {
        try {
          (item as any).focus({ focusVisible: false, preventScroll: true });
        } catch {
          item.focus({ preventScroll: true });
        }
      }
    },
    []
  );

  return (
    <div className="sheet-dd">
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className={`board-trigger${triggerClassName ? ` ${triggerClassName}` : ""}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title={tooltip}
        onPointerDown={handleTriggerPointerDown}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
        {...({
          commandfor: menuId,
          command: "toggle-popover",
        } as any)}
      >
        <span className="board-trigger-label">{label}</span>
        <svg
          className="board-trigger-chevron"
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4 6L8 10L12 6"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {/* Immediately after trigger so browsers do not infer aria-details */}
      <div
        ref={popoverRef}
        id={menuId}
        popover="auto"
        className={`board-sheet${sheetClassName ? ` ${sheetClassName}` : ""}`}
        data-theme={theme}
        onKeyDown={handlePopoverKeyDown}
      >
        {/* Nested inside popover so Chromium preserves focusgroup keyboard behavior */}
        <div
          ref={menuGroupRef}
          aria-labelledby={triggerId}
          className="board-sheet-inner"
          {...({ focusgroup: "menu nomemory" } as any)}
        >
          {children({ closeMenu, handleItemPointerMove })}
        </div>
      </div>
    </div>
  );
}
