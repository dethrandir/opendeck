import type { CardDefinition } from "@opendeck/shared";
import { cardPortraitUrl } from "../game.js";

export function CardPortrait({
  card,
  className = "",
}: {
  card?: CardDefinition;
  className?: string;
}) {
  const url = card ? cardPortraitUrl(card.id, card.assets) : null;
  const initial = card?.name.slice(0, 1).toUpperCase() ?? "?";
  return (
    <span className={`portrait ${className}`.trim()} aria-hidden="true">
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
      <span className="portrait-fallback">{initial}</span>
    </span>
  );
}
