import React, { useEffect, useState } from "react";
import type { ScopeSummary } from "./BoardPicker";

interface ScopePickerOverlayProps {
  scopes: readonly ScopeSummary[];
  onChooseScope: (scopeDir: string) => Promise<void>;
}

export function ScopePickerOverlay({
  scopes,
  onChooseScope,
}: ScopePickerOverlayProps) {
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && scopes.length > 0 && !submitting) {
        e.preventDefault();
        onChooseScope(scopes[0].scope_dir);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onChooseScope, scopes, submitting]);

  const handleSelect = async (scopeDir: string) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onChooseScope(scopeDir);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="scope-picker-backdrop" role="region" aria-label="Select project">
      <div className="scope-picker-card">
        <div className="scope-picker-header">
          <div className="scope-picker-title">Select Project</div>
        </div>

        <div className="scope-picker-list">
          {scopes.map((s) => (
            <button
              key={s.scope_dir}
              type="button"
              className="scope-picker-option"
              disabled={submitting}
              onClick={() => handleSelect(s.scope_dir)}
            >
              <span className="scope-picker-opt-body">
                <span className="scope-picker-opt-name">{s.label}</span>
                <span
                  className="scope-picker-opt-path"
                  title={s.workspace_dir || s.scope_dir}
                >
                  {s.workspace_dir || s.scope_dir}
                </span>
              </span>
              <span className="scope-picker-opt-arrow" aria-hidden="true">
                →
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
