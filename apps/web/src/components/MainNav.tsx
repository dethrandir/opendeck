import { BarChart3, FlaskConical, Layers3, Swords } from "lucide-react";

export type MainView = "play" | "decks" | "profile" | "sandbox";

const items: Array<{
  id: MainView;
  label: string;
  icon: typeof Swords;
}> = [
  { id: "play", label: "Play", icon: Swords },
  { id: "decks", label: "Decks", icon: Layers3 },
  { id: "sandbox", label: "Sandbox", icon: FlaskConical },
  { id: "profile", label: "Profile", icon: BarChart3 },
];

export function MainNav({
  view,
  onChange,
}: {
  view: MainView;
  onChange: (view: MainView) => void;
}) {
  return (
    <nav className="main-nav" aria-label="Main sections" data-testid="main-nav">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            className={`main-nav-link ${view === item.id ? "is-current" : ""}`}
            data-testid={`nav-${item.id}`}
            aria-current={view === item.id ? "page" : undefined}
            onClick={() => onChange(item.id)}
          >
            <Icon size={15} strokeWidth={1.7} aria-hidden="true" />
            {item.label}
          </button>
        );
      })}
    </nav>
  );
}
