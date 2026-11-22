import type { CSSProperties } from "react";
import type {
  ObservedBoardCard,
  ObservedHandCard,
  StatusMap,
  TargetSpec,
} from "@opendeck/shared";
import { motion } from "framer-motion";
import {
  Ban,
  Eye,
  Lock,
  Shield,
  Sparkles,
  Swords,
  Target,
} from "lucide-react";
import { cardPortraitUrl, targetKey } from "../game.js";
import {
  rarityPresentation,
  rarityStyleVars,
} from "../effects/rarity.js";
import { applyCardTilt, resetCardTilt } from "../effects/foil.js";
import { useMotionAllowed } from "../effects/presentation.js";

function statusList(statuses: StatusMap): Array<{ label: string; icon: string }> {
  const out: Array<{ label: string; icon: string }> = [];
  if (statuses.locked) out.push({ label: "Locked", icon: "lock" });
  if (statuses.shield) out.push({ label: "Shield", icon: "shield" });
  if (statuses.bleeding > 0)
    out.push({ label: `Bleeding ${statuses.bleeding}`, icon: "bleed" });
  if (statuses.vitality > 0)
    out.push({ label: `Vitality ${statuses.vitality}`, icon: "vitality" });
  if (statuses.immune) out.push({ label: "Immune", icon: "immune" });
  if (statuses.spy) out.push({ label: "Spy", icon: "spy" });
  if (statuses.resilience) out.push({ label: "Resilience", icon: "resilience" });
  if (statuses.doomed) out.push({ label: "Doomed", icon: "doomed" });
  return out;
}

function StatusIcon({ icon }: { icon: string }) {
  switch (icon) {
    case "lock":
      return <Lock size={10} />;
    case "shield":
      return <Shield size={10} />;
    case "bleed":
      return <Swords size={10} />;
    case "vitality":
      return <Sparkles size={10} />;
    case "immune":
      return <Eye size={10} />;
    case "doomed":
      return <Ban size={10} />;
    default:
      return <Target size={10} />;
  }
}

function Art({
  cardId,
  name,
  assets,
}: {
  cardId: string;
  name: string;
  assets?: { portrait?: string };
}) {
  const url = cardPortraitUrl(cardId, assets);
  return (
    <span className="card-art">
      {url ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          draggable={false}
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
      ) : null}
      <span className="card-art-fallback" aria-hidden="true">
        {name.slice(0, 1)}
      </span>
    </span>
  );
}

export function HandCard({
  card,
  selected,
  disabled,
  onSelect,
  onPointerDown,
  dragging = false,
  compact = false,
}: {
  card: ObservedHandCard;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  onPointerDown?: (event: React.PointerEvent<HTMLButtonElement>) => void;
  dragging?: boolean;
  compact?: boolean;
}) {
  const power = card.basePower ?? card.provision;
  const rarity = rarityPresentation(card.rarity);
  const abilityLabel = card.ability
    ? `${card.ability.name}: ${card.ability.description}`
    : "Strength only — no ability";
  return (
    <button
      type="button"
      className={[
        "card",
        "hand-card",
        `rarity-${card.rarity}`,
        `frame-${rarity.frame}`,
        selected ? "is-selected" : "",
        compact ? "is-compact" : "",
        dragging ? "is-dragging" : "",
      ].join(" ")}
      data-testid="hand-card"
      data-instance-id={card.instanceId}
      data-card-id={card.cardId}
      data-rarity={card.rarity}
      data-rarity-frame={rarity.frame}
      data-has-ability={card.ability ? "true" : "false"}
      style={rarityStyleVars(card.rarity) as CSSProperties}
      aria-label={`${rarity.label} ${card.type === "special" ? "special" : card.row ?? card.type} ${card.name}. ${power} power. ${abilityLabel}`}
      title={`${card.name} — ${rarity.label} — ${abilityLabel}`}
      aria-pressed={selected}
      aria-grabbed={dragging}
      disabled={disabled}
      onPointerDown={(event) => {
        onPointerDown?.(event);
      }}
      onPointerMove={(event) => {
        if (disabled) return;
        applyCardTilt(event.currentTarget, event.clientX, event.clientY, event.pointerType);
      }}
      onPointerLeave={(event) => {
        resetCardTilt(event.currentTarget);
      }}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
    >
      <span className="rarity-frame" aria-hidden="true" />
      <span className="foil-sheen" aria-hidden="true" />
      <Art cardId={card.cardId} name={card.name} assets={card.assets} />
      <span className="card-shade" aria-hidden="true" />
      <span className="card-power">{power}</span>
      <span className="card-provision">{card.provision}</span>
      <span className="card-copy">
        <span className="card-rarity" data-testid="card-rarity">
          {rarity.label}
        </span>
        <span className="card-name">{card.name}</span>
        <span className="card-ability">
          {card.ability?.name ?? "Strength only"}
        </span>
      </span>
      <span className="card-foot">
        <span className="card-type">{card.type === "special" ? "Special" : card.row ?? card.type}</span>
        <span className="card-trigger">{card.ability?.trigger ?? "plain"}</span>
      </span>
    </button>
  );
}

export function BoardCardView({
  card,
  target,
  orderAction,
  onTarget,
  onOrder,
  dimmed,
}: {
  card: ObservedBoardCard;
  target?: TargetSpec;
  orderAction?: boolean;
  onTarget?: () => void;
  onOrder?: () => void;
  dimmed?: boolean;
}) {
  const statuses = statusList(card.statuses);
  const rarity = rarityPresentation(card.rarity);
  const motionAllowed = useMotionAllowed();
  return (
    <motion.div
      layout={motionAllowed}
      initial={motionAllowed ? { opacity: 0, y: -7, scale: 0.96 } : undefined}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={
        motionAllowed
          ? { duration: 0.26, ease: [0.2, 0.8, 0.2, 1] }
          : { duration: 0 }
      }
      className={[
        "board-card",
        `rarity-${card.rarity}`,
        `frame-${rarity.frame}`,
        card.effectivePower <= 0 ? "is-dead" : "",
        target ? "is-targetable" : "",
        dimmed ? "is-dimmed" : "",
      ].join(" ")}
      data-testid="board-card"
      data-instance-id={card.instanceId}
      data-card-id={card.cardId}
      data-rarity={card.rarity}
      data-rarity-frame={rarity.frame}
      style={rarityStyleVars(card.rarity) as CSSProperties}
      title={`${card.name} — ${rarity.label}${card.ability ? ` — ${card.ability.name}: ${card.ability.description}` : ""}`}
      onPointerMove={(event) => {
        applyCardTilt(event.currentTarget, event.clientX, event.clientY, event.pointerType);
      }}
      onPointerLeave={(event) => {
        resetCardTilt(event.currentTarget);
      }}
    >
      <span className="rarity-frame" aria-hidden="true" />
      <span className="foil-sheen" aria-hidden="true" />
      <Art cardId={card.cardId} name={card.name} assets={card.assets} />
      <span className="board-power">{card.effectivePower}</span>
      {card.boost > 0 ? <span className="board-boost">+{card.boost}</span> : null}
      {card.damage > 0 ? <span className="board-damage">-{card.damage}</span> : null}
      {card.auraModifier !== 0 ? (
        <span className="board-aura">
          {card.auraModifier > 0 ? "+" : ""}
          {card.auraModifier}
        </span>
      ) : null}
      <span className="board-card-name">{card.name}</span>
      <span className="board-rarity" data-testid="card-rarity">
        {rarity.label}
      </span>
      {statuses.length > 0 ? (
        <span className="status-row">
          {statuses.map((status) => (
            <span className="status-chip" key={status.label} title={status.label}>
              <StatusIcon icon={status.icon} />
              <span className="sr-only">{status.label}</span>
            </span>
          ))}
        </span>
      ) : null}
      {target ? (
        <button
          type="button"
          className="target-ring"
          data-testid="target"
          data-target-key={targetKey(target)}
          data-target-side={target.side}
          data-target-row={target.row}
          aria-label={`Target ${card.name}`}
          onClick={(event) => {
            event.stopPropagation();
            onTarget?.();
          }}
        >
          <Target size={14} />
        </button>
      ) : null}
      {orderAction ? (
        <button
          type="button"
          className="order-button"
          data-testid="order-action"
          data-instance-id={card.instanceId}
          aria-label={`Activate ${card.name} order`}
          onClick={(event) => {
            event.stopPropagation();
            onOrder?.();
          }}
        >
          Order
        </button>
      ) : null}
    </motion.div>
  );
}

export function CardBack({ small = false }: { small?: boolean }) {
  return (
    <span className={`card-back ${small ? "is-small" : ""}`} aria-hidden="true">
      <span className="card-back-crest">OD</span>
      <span className="card-back-lines" />
    </span>
  );
}
