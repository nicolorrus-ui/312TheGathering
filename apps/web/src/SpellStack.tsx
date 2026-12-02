// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { CardImage, cardArtURL, imageIdentity, type CardHover } from "./CardImages";
import type { StackObject, Target } from "./protocol";

export type StackEntry = StackObject & { pending?: boolean; renderKey?: string };

type Props = { objects: StackEntry[]; targets?: Target[]; targetIds: string[]; max: number; hoverCard: CardHover;
  toggleTarget: (id: string) => void; inspect: (id: string) => void };

export function SpellStack({ objects, targets, targetIds, max, hoverCard, toggleTarget, inspect }: Props) {
  const pile = useRef<HTMLElement>(null);
  const pileId = useId();
  const [collapsed, setCollapsed] = useState(false);
  const topId = objects[0]?.renderKey ?? objects[0]?.id;
  const active = objects.length > 0;
  useLayoutEffect(() => {
    pile.current?.scrollTo({ left: 0 });
    if (!active) setCollapsed(false);
  }, [active, topId]);
  useEffect(() => {
    const stack = pile.current;
    if (!stack) return;
    // Native horizontal scrolling handles touch and trackpads. A vertical mouse wheel
    // moves toward older cards, releasing the page scroll again at either end.
    function wheel(event: WheelEvent) {
      if (!stack || event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY) return;
      const extent = stack.scrollWidth - stack.clientWidth;
      if (extent <= 1 || (event.deltaY > 0 ? stack.scrollLeft <= 1 - extent : stack.scrollLeft >= -1)) return;
      const scale = event.deltaMode === 2 ? stack.clientWidth : event.deltaMode === 1 ? 16 : 1;
      event.preventDefault();
      stack.scrollBy({ left: -event.deltaY * scale });
    }
    stack.addEventListener("wheel", wheel, { passive: false });
    return () => stack.removeEventListener("wheel", wheel);
  }, [active]);

  return <div className="stack-position" data-collapsed={active ? collapsed : undefined}
    data-motion-zone={!active || !collapsed ? "stack" : undefined}>
    {active && <>
      <button type="button" className="stack-toggle" aria-label={collapsed ? "Expand stack" : "Collapse stack"}
        aria-expanded={!collapsed} aria-controls={pileId} data-motion-zone={collapsed ? "stack" : undefined}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          hoverCard();
          setCollapsed(value => !value);
        }}>{collapsed ? "<" : ">"}</button>
      <div className="stack-clip">
        <aside id={pileId} ref={pile} className="stack" inert={collapsed} aria-hidden={collapsed || undefined}
          aria-label="Spell and ability stack"
          onKeyDown={(event) => {
            if (event.key !== "Home" && event.key !== "End") return;
            event.preventDefault();
            const first = event.key === "Home";
            const card = event.currentTarget.querySelector<HTMLButtonElement>(first ? "button:first-child" : "button:last-child");
            card?.focus({ preventScroll: true });
            event.currentTarget.scrollTo({ left: first ? 0 : -event.currentTarget.scrollWidth });
          }}>
          {objects.map((object, depth) => {
            const target = !object.pending && targets?.find((choice) => choice.kind === "spell" && choice.objectId === object.id);
            const selected = Boolean(target && (target.selected || targetIds.includes(target.responseId)));
            const canSelect = target && !target.selected && (selected || max === 1 || targetIds.length < max);
            const face = object.identity?.name ? imageIdentity(object.identity, object.copy) : undefined;
            const label = face?.name || object.text;
            const targetNames = object.targets?.map(target => target.label).filter(Boolean).join(", ");
            const affectedNames = object.affected?.map(recipient => recipient.label).filter(Boolean).join(", ");
            // Forge sends the next object to resolve first. Keep this order for keyboard navigation,
            // and paint each older card underneath it with a visible, clickable edge.
            return <button key={(object.renderKey ?? object.id) + (face ? cardArtURL(face) : "")} type="button" data-stack-id={object.id}
              data-pending={object.pending || undefined}
              style={{ "--stack-depth": depth, zIndex: objects.length - depth } as CSSProperties}
              title={object.text} aria-label={label} aria-description={[object.copy && "Copy", object.text !== label && object.text,
                targetNames && `Targets ${targetNames}`, affectedNames && `Affects ${affectedNames}`].filter(Boolean).join(". ") || undefined}
              aria-pressed={target ? selected : undefined} data-actionable={Boolean(canSelect)}
              onMouseEnter={(event) => hoverCard(face, event.currentTarget)} onMouseLeave={() => hoverCard()}
              onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) hoverCard(face, event.currentTarget); }}
              onBlur={() => hoverCard()}
              onContextMenu={(event) => { event.preventDefault(); inspect(object.id); }}
              onClick={() => canSelect ? toggleTarget(target.responseId) : inspect(object.id)}>
              {face ? <><span className="stack-card-label">{label}</span>
                <CardImage identity={face} className="stack-card-image" decorative eager /></>
                : <span className="stack-card-back card-back" aria-hidden="true" />}
              {object.copy && <span className="permanent-status copy-tag" title="Copy">Copy</span>}
              {depth > 0 && <span className="stack-edge" aria-hidden="true">{label}</span>}
            </button>;
          })}
        </aside>
      </div>
    </>}
  </div>;
}
