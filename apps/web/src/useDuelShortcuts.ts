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
          target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]') ||
          board.querySelector(".mana-choice-menu") || (event.key !== "Escape" && board.querySelector(".inspection"))) return;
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
      if (event.key === "Tab" || event.key === "Escape" || event.key.startsWith("Arrow")) pointerControl.current = null;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const board = shortcutBoard(event), target = event.target;
      if (!board || !(target instanceof HTMLElement)) return;
      const key = event.key === " " ? "Space" : event.key.length === 1 ? event.key.toUpperCase() : event.key;
      if (!["Space", "Enter", "Escape", "S", "P", "T", "E", "G", "X", "L"].includes(key)) return;
      const space = key === "Space" || key === "Enter";
      if (space && target.closest(".stack-toggle")) {
        if (event.repeat) event.preventDefault();
        return;
      }
      if ((space || key === "Escape") && target.closest(".field-settings, .priority-settings, .decision-settings")) return;
      if (target.closest(".log") && key !== "L") return;

      if (key === "L") {
        const log = board.querySelector<HTMLElement>('summary[aria-keyshortcuts="L"]');
        if (log) { event.preventDefault(); if (!event.repeat) log.click(); }
        return;
      }
      if (key === "G" || key === "X") {
        const zone = key === "G" ? "graveyard" : "exile";
        const source = board.querySelector<HTMLButtonElement>(`.own-info .zone-button[data-motion-zone="${zone}"]:enabled`);
        if (source) { event.preventDefault(); if (!event.repeat) source.click(); }
        return;
      }
      if (key === "Escape") {
        const button = board.querySelector<HTMLButtonElement>('.inspection button[aria-keyshortcuts="Escape"]:enabled') ??
          board.querySelector<HTMLButtonElement>('.decision button[aria-keyshortcuts="Escape"]:enabled, .stop-yield:enabled, .priority-actions button[aria-keyshortcuts="Escape"]:enabled');
        if (button) { event.preventDefault(); if (!event.repeat) button.click(); }
        return;
      }
      if (!actionsEnabled()) return;
      const panel = board.querySelector(".action-dock .decision") ?? board.querySelector(".priority-actions");
      const buttons = panel?.querySelectorAll<HTMLButtonElement>(`button[aria-keyshortcuts~="${space ? "Space" : key}"]:enabled`);
      // Yield hotkeys also work with the menu closed. A minimized decision may have two Confirm controls.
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
