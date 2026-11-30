// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useEffect, useEffectEvent, useRef } from "react";

const focusableControl = 'button, a[href], summary, [role="button"], [tabindex]';

export function useDuelShortcuts(enabled: boolean) {
  const boardRef = useRef<HTMLElement>(null);
  const pointerControl = useRef<Element | null>(null);
  const actionsEnabled = useEffectEvent(() => enabled);

  useEffect(() => {
    const held = new Set<string>();
    let controlTap = false;
    function cancelTap() { controlTap = false; }
    function resetKeys() { held.clear(); cancelTap(); }

    function shortcutBoard(event: KeyboardEvent) {
      const board = boardRef.current, target = event.target;
      if (!board || !(target instanceof HTMLElement) || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          (target !== document.body && target !== document.documentElement && !board.contains(target)) ||
          target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], .log') ||
          board.querySelector(".inspection, .mana-choice-menu")) return;
      return board;
    }

    function pointerDown(event: PointerEvent) {
      cancelTap();
      pointerControl.current = event.target instanceof Element ? event.target.closest(focusableControl) : null;
    }

    // Release distinguishes a standalone modifier from browser and editing shortcuts.
    function keyUp(event: KeyboardEvent) {
      held.delete(event.code || event.key);
      const toggle = controlTap && event.key === "Control" && !held.size;
      cancelTap();
      if (toggle) shortcutBoard(event)?.querySelector<HTMLButtonElement>('[aria-keyshortcuts="Control"]:enabled')?.click();
    }

    function keyDown(event: KeyboardEvent) {
      held.add(event.code || event.key);
      if (event.key === "Control") {
        if (!event.repeat) controlTap = held.size === 1 && !event.altKey && !event.shiftKey && !event.metaKey &&
          Boolean(shortcutBoard(event)?.querySelector('[aria-keyshortcuts="Control"]:enabled'));
        return;
      }
      cancelTap();
      if (event.key === "Tab" || event.key.startsWith("Arrow")) pointerControl.current = null;
      if (!actionsEnabled() || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const space = event.key === " ";
      if (!space && event.key.toLowerCase() !== "e") return;

      const board = shortcutBoard(event);
      const target = event.target;
      if (!board || !(target instanceof HTMLElement)) return;

      const panel = board.querySelector(".action-dock .decision") ?? board.querySelector(".priority-actions");
      const key = space ? "Space" : "E";
      const buttons = panel?.querySelectorAll<HTMLButtonElement>(`button[aria-keyshortcuts="${key}"]:enabled`);
      // E also works with the Auto-pass menu closed. A minimized decision can
      // render a second Confirm, so Space must use the one the player can see.
      const button = Array.from(buttons ?? []).find(candidate => !space || candidate.getClientRects().length > 0);
      const focused = target.closest(focusableControl);
      if (space && focused && focused !== button && focused !== pointerControl.current) return;
      if (!button) {
        // A pointer-selected card can keep focus while its confirmation is
        // disabled (for example, while choosing a defender). Don't click it twice.
        if (space && focused === pointerControl.current && focused?.matches("button[aria-pressed], .table-card") &&
            panel?.querySelector('[aria-keyshortcuts="Space"]')) event.preventDefault();
        return;
      }
      event.preventDefault();
      if (!event.repeat) button.click();
    }

    document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("wheel", cancelTap, { capture: true, passive: true });
    document.addEventListener("keydown", keyDown);
    document.addEventListener("keyup", keyUp);
    document.addEventListener("visibilitychange", resetKeys);
    window.addEventListener("blur", resetKeys);
    return () => {
      document.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("wheel", cancelTap, true);
      document.removeEventListener("keydown", keyDown);
      document.removeEventListener("keyup", keyUp);
      document.removeEventListener("visibilitychange", resetKeys);
      window.removeEventListener("blur", resetKeys);
    };
  }, []);

  return boardRef;
}
