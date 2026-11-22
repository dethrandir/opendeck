import { AnimatePresence, motion } from "framer-motion";
import type { CardFlight } from "../effects/useCardFlights.js";

/**
 * Shared fixed-position flight ghosts. The match board and the development
 * kitchen sink both feed real `useCardFlights` measurements through this
 * component, so the preview cannot drift from the table.
 */
export function CardFlightLayer({
  flights,
  completeFlight,
  motionAllowed,
}: {
  flights: CardFlight[];
  completeFlight: (id: string) => void;
  motionAllowed: boolean;
}) {
  return (
    <AnimatePresence>
      {flights.map((flight) => (
        <motion.div
          key={flight.id}
          className={`card-flight rarity-${flight.rarity}`}
          data-testid="card-flight"
          aria-hidden="true"
          style={{
            position: "fixed",
            left: flight.from.left,
            top: flight.from.top,
            width: flight.from.width,
            height: flight.from.height,
            transformOrigin: "top left",
          }}
          initial={{ x: 0, y: 0, scale: 1, opacity: 0.96, rotate: 0 }}
          animate={{
            x:
              flight.to.left -
              flight.from.left +
              (flight.to.width - flight.from.width) / 2,
            y:
              flight.to.top -
              flight.from.top +
              (flight.to.height - flight.from.height) / 2,
            scale: flight.from.width > 0 ? flight.to.width / flight.from.width : 1,
            opacity: 0.12,
            rotate: 2.5,
          }}
          exit={{ opacity: 0 }}
          transition={{ duration: motionAllowed ? 0.46 : 0, ease: [0.2, 0.8, 0.2, 1] }}
          onAnimationComplete={() => completeFlight(flight.id)}
        >
          {flight.artUrl ? <img src={flight.artUrl} alt="" draggable={false} /> : null}
          <span className="card-flight-power">{flight.power}</span>
          <span className="card-flight-name">{flight.name}</span>
        </motion.div>
      ))}
    </AnimatePresence>
  );
}
