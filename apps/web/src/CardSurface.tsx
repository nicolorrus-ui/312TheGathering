// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Hexproof contributors

import type { ReactNode } from "react";
import { CardImage, imageIdentity } from "./CardImages";
import type { Card } from "./protocol";
import "./card-surface.css";

export type SurfaceCard = Pick<Card, "visible" | "faceDown" | "identity" | "copy" | "summoningSick" | "typeLine" | "oracle">;
export type SurfaceDetails = { manaCost?: string; typeLine?: string; oracle?: string };

/** A prepared copy represents its own spell. Look up that spell's printing by name. */
export function surfaceIdentity(card: SurfaceCard, prepared = false, manaCost?: string) {
  if (!card.visible || card.faceDown || !card.identity?.name) return undefined;
  if (!prepared) return imageIdentity(card.identity, card.copy);
  return { name: card.identity.name, setCode: "", collectorNumber: "",
    spellDetails: { manaCost, typeLine: card.typeLine, oracle: card.oracle } };
}

export function CardSurface({ card, sourceLabel, prepared = false, manaCost, unavailable = false, art, children }: {
  card: SurfaceCard; sourceLabel?: string; prepared?: boolean; manaCost?: string; unavailable?: boolean;
  art?: string; children?: ReactNode;
}) {
  const face = surfaceIdentity(card, prepared, manaCost);
  return <span className="card-surface" aria-hidden="true" data-external={sourceLabel || undefined}
    data-unavailable={sourceLabel && unavailable || undefined}>
    <span className="card-paper-edge" />
    <span className="card-paper-back card-back" />
    <span className="card-paper-front">
      <span className="card-texture">
        {face ? <CardImage identity={face} className="table-card-image" art={art} decorative compact eager fallbackName />
          : <span className="card-texture-back card-back" />}
      </span>
      <span className="card-coating" />
      <span className="card-reflection" />
    </span>
    {sourceLabel && <span className="card-zone-tag">{sourceLabel}</span>}
    {(card.copy || card.summoningSick || children) && <span className="card-surface-state">
      {card.copy && <span className="permanent-status copy-tag" title="Copy">Copy</span>}
      {card.summoningSick && <span className="permanent-status sickness-tag" title="Summoning sickness">zzZ</span>}
      {children}
    </span>}
  </span>;
}
