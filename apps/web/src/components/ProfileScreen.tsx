import { useEffect, type ReactNode } from "react";
import {
  Activity,
  BarChart3,
  CalendarDays,
  Crown,
  Flame,
  History,
  ShieldCheck,
  Sparkles,
  Swords,
  Target,
  Trophy,
  UserRound,
} from "lucide-react";
import type {
  RecentMatchEntry,
  UserCardStatEntry,
  UserLeaderStatEntry,
  UserRivalryEntry,
} from "@opendeck/shared";
import { useAppStore } from "../store.js";
import { CardPortrait } from "./CardPortrait.js";
import { AppHeader } from "./Shell.js";

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function formatDate(value: string | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function duration(match: RecentMatchEntry): string {
  if (!match.finishedAt) return "—";
  const start = new Date(match.startedAt).getTime();
  const finish = new Date(match.finishedAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(finish) || finish < start) {
    return "—";
  }
  const seconds = Math.round((finish - start) / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function ResultChip({ result }: { result: RecentMatchEntry["result"] }) {
  return (
    <span className={`result-chip result-${result}`}>
      {result === "win" ? "Win" : result === "loss" ? "Loss" : "Draw"}
    </span>
  );
}

function StatCard({
  label,
  value,
  detail,
  icon,
  accent = false,
  testId,
}: {
  label: string;
  value: string;
  detail: string;
  icon: ReactNode;
  accent?: boolean;
  testId?: string;
}) {
  return (
    <article className={`stat-card ${accent ? "is-accent" : ""}`}>
      <span className="stat-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="stat-label">{label}</span>
      <strong className="stat-value" data-testid={testId}>
        {value}
      </strong>
      <span className="stat-detail">{detail}</span>
    </article>
  );
}

function RivalryRow({ rivalry }: { rivalry: UserRivalryEntry }) {
  const winRate =
    rivalry.matchesPlayed > 0 ? rivalry.wins / rivalry.matchesPlayed : 0;
  return (
    <div className="rivalry-row" data-testid="rivalry-row">
      <span className="rival-avatar" aria-hidden="true">
        <UserRound size={16} />
      </span>
      <div className="rival-copy">
        <strong>{rivalry.opponentDisplayName}</strong>
        <span>@{rivalry.opponentUsername}</span>
      </div>
      <div className="rival-record">
        <span className="rival-wins">{rivalry.wins}W</span>
        <span className="rival-losses">{rivalry.losses}L</span>
        <span className="rival-draws">{rivalry.draws}D</span>
      </div>
      <div className="rival-rate" data-testid="rivalry-rate">
        <span className="rival-rate-bar">
          <span style={{ width: `${percent(winRate)}` }} />
        </span>
        <strong>{percent(winRate)}</strong>
      </div>
    </div>
  );
}

function LeaderStatRow({ entry }: { entry: UserLeaderStatEntry }) {
  const cards = useAppStore((state) => state.cards);
  const leader = cards[entry.leaderCardId];
  return (
    <div className="leader-stat-row" data-testid="leader-stat-row">
      <CardPortrait card={leader} className="leader-stat-portrait" />
      <div className="leader-stat-copy">
        <strong>{entry.leaderName}</strong>
        <span>
          {entry.matchesPlayed} matches · {entry.wins}W · {entry.losses}L ·{" "}
          {entry.draws}D
        </span>
      </div>
      <div className="leader-stat-rate">
        <span className="leader-stat-bar">
          <span style={{ width: `${percent(entry.winRate)}` }} />
        </span>
        <strong data-testid="leader-stat-winrate">{percent(entry.winRate)}</strong>
      </div>
    </div>
  );
}

function TopCard({ entry }: { entry: UserCardStatEntry }) {
  const cards = useAppStore((state) => state.cards);
  const card = cards[entry.cardId];
  return (
    <div className="top-card-row" data-testid="top-card">
      <CardPortrait card={card} className="top-card-portrait" />
      <div className="top-card-copy">
        <strong>{entry.cardName}</strong>
        <span data-testid="top-card-record">
          {entry.wins}W · {entry.losses}L · {entry.draws}D ·{" "}
          {entry.timesPlayed} plays
        </span>
        <span>
          {entry.totalDamage} damage · {entry.totalBoost} boost
        </span>
      </div>
      <div className="top-card-rate">
        <strong data-testid="top-card-winrate">{percent(entry.winRate)}</strong>
        <span>match win rate</span>
      </div>
    </div>
  );
}

export function ProfileScreen({ nav }: { nav?: ReactNode }) {
  const user = useAppStore((state) => state.user);
  const stats = useAppStore((state) => state.stats);
  const statsStatus = useAppStore((state) => state.statsStatus);
  const statsError = useAppStore((state) => state.statsError);
  const loadStats = useAppStore((state) => state.loadStats);
  const cards = useAppStore((state) => state.cards);
  const decks = useAppStore((state) => state.decks);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const aggregate = stats?.stats;
  const noMatches = aggregate?.matchesPlayed === 0;

  return (
    <div className="app-shell" data-testid="profile-screen">
      <AppHeader nav={nav} />
      <main className="profile-screen">
        <section className="profile-hero">
          <div className="profile-identity">
            <span className="profile-avatar" aria-hidden="true">
              {(user?.displayName ?? "P").slice(0, 1).toUpperCase()}
            </span>
            <div>
              <p className="eyebrow">The player's ledger</p>
              <h1>{user?.displayName ?? "Player"}</h1>
              <p className="profile-handle">
                @{user?.username ?? "player"} · joined {formatDate(user?.createdAt)}
              </p>
            </div>
          </div>
          <div className="profile-mark" aria-hidden="true">
            <Trophy size={22} strokeWidth={1.3} />
            <span>{aggregate ? percent(aggregate.winRate) : "—"}</span>
            <small>win rate</small>
          </div>
        </section>

        {statsStatus === "loading" && !aggregate ? (
          <div className="profile-loading" data-testid="profile-loading">
            <BarChart3 size={28} strokeWidth={1.2} />
            <strong>Reading the ledger…</strong>
            <p>Matches, rivalries and every card you have played.</p>
          </div>
        ) : statsStatus === "error" ? (
          <div className="profile-error" role="alert">
            <strong>The ledger is unavailable.</strong>
            <p>{statsError ?? "Try again in a moment."}</p>
            <button
              type="button"
              className="button button-outline"
              onClick={() => void loadStats()}
            >
              Retry
            </button>
          </div>
        ) : aggregate ? (
          <>
            <section className="stat-grid" aria-label="Match record">
              <StatCard
                label="Matches"
                value={String(aggregate.matchesPlayed)}
                detail={`${aggregate.wins} wins · ${aggregate.losses} losses · ${aggregate.draws} draws`}
                icon={<Swords size={17} />}
                accent
                testId="stat-matches"
              />
              <StatCard
                label="Win rate"
                value={percent(aggregate.winRate)}
                detail="Across finished matches"
                icon={<Target size={17} />}
                testId="stat-winrate"
              />
              <StatCard
                label="Win streak"
                value={String(aggregate.currentWinStreak)}
                detail={`Best ${aggregate.bestWinStreak}`}
                icon={<Flame size={17} />}
                testId="stat-streak"
              />
              <StatCard
                label="Best streak"
                value={String(aggregate.bestWinStreak)}
                detail="Longest run of wins"
                icon={<Trophy size={17} />}
                testId="stat-best-streak"
              />
            </section>

            <div className="profile-columns">
              <section className="paper-panel profile-ledger" aria-labelledby="record-heading">
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">The tally</p>
                    <h2 id="record-heading">Round craft</h2>
                  </div>
                  <span className="ledger-stamp">
                    <ShieldCheck size={13} />
                    Lifetime record
                  </span>
                </div>
                <dl className="ledger-facts">
                  <div>
                    <dt>Rounds won</dt>
                    <dd>{aggregate.roundsWon}</dd>
                  </div>
                  <div>
                    <dt>Rounds lost</dt>
                    <dd>{aggregate.roundsLost}</dd>
                  </div>
                  <div>
                    <dt>Highest round</dt>
                    <dd>{aggregate.highestRoundPower}</dd>
                  </div>
                  <div>
                    <dt>Damage dealt</dt>
                    <dd>{aggregate.totalDamageDealt}</dd>
                  </div>
                  <div>
                    <dt>Boost given</dt>
                    <dd>{aggregate.totalBoostGiven}</dd>
                  </div>
                  <div>
                    <dt>Cards played</dt>
                    <dd>{aggregate.totalCardsPlayed}</dd>
                  </div>
                  <div>
                    <dt>Emotes sent</dt>
                    <dd>{aggregate.totalEmotesSent}</dd>
                  </div>
                  <div>
                    <dt>Last played</dt>
                    <dd>
                      {aggregate.matchesPlayed > 0
                        ? formatDate(aggregate.updatedAt)
                        : "Not yet"}
                    </dd>
                  </div>
                </dl>
                <div className="streak-ribbon">
                  <Flame size={22} strokeWidth={1.3} />
                  <div>
                    <strong>
                      {aggregate.currentWinStreak > 0
                        ? `${aggregate.currentWinStreak} match streak alive`
                        : "No streak on the line"}
                    </strong>
                    <span>
                      Best run: {aggregate.bestWinStreak}{" "}
                      {aggregate.bestWinStreak === 1 ? "match" : "matches"}.
                    </span>
                  </div>
                </div>
              </section>

              <section className="paper-panel profile-rivalries" aria-labelledby="rivalries-heading">
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">Head to head</p>
                    <h2 id="rivalries-heading">Rivalries</h2>
                  </div>
                  <span className="ledger-stamp">
                    <Activity size={13} />
                    {stats?.rivalries.length ?? 0}
                  </span>
                </div>
                <div data-testid="rivalries">
                  {stats && stats.rivalries.length > 0 ? (
                    stats.rivalries.map((rivalry) => (
                      <RivalryRow
                        key={rivalry.opponentUserId}
                        rivalry={rivalry}
                      />
                    ))
                  ) : (
                    <div className="ledger-empty" data-testid="rivalries-empty">
                      <Swords size={24} strokeWidth={1.2} />
                      <strong>No rivalries yet.</strong>
                      <p>Play another player and this ledger starts keeping score.</p>
                    </div>
                  )}
                </div>
              </section>
            </div>

            <section className="paper-panel profile-leaders" aria-labelledby="leaders-heading">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Command</p>
                  <h2 id="leaders-heading">Leader record</h2>
                </div>
                <span className="ledger-stamp">
                  <Crown size={13} />
                  Win rate with each leader
                </span>
              </div>
              <div data-testid="leader-stats">
                {stats && stats.leaderStats.length > 0 ? (
                  stats.leaderStats.map((entry) => (
                    <LeaderStatRow key={entry.leaderCardId} entry={entry} />
                  ))
                ) : (
                  <div className="ledger-empty">
                    <Crown size={24} strokeWidth={1.2} />
                    <strong>No leader record yet.</strong>
                    <p>Lead a finished match and this record starts keeping score.</p>
                  </div>
                )}
              </div>
            </section>

            <div className="profile-columns is-history">
              <section className="paper-panel profile-history" aria-labelledby="history-heading">
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">Recent tables</p>
                    <h2 id="history-heading">Match history</h2>
                  </div>
                  <span className="ledger-stamp">
                    <History size={13} />
                    {stats?.recentMatches.length ?? 0}
                  </span>
                </div>
                <div data-testid="match-history">
                  {stats && stats.recentMatches.length > 0 ? (
                    stats.recentMatches.map((match) => {
                      const leader = cards[match.leaderCardId];
                      const deck = decks.find((entry) => entry.id === match.deckId);
                      return (
                        <article
                          className="history-row"
                          data-testid="history-row"
                          key={match.matchId}
                        >
                          <ResultChip result={match.result} />
                          <div className="history-copy">
                            <strong>{match.opponentDisplayName}</strong>
                            <span>
                              {match.mode === "bot" ? "Bot table" : "Private table"} ·{" "}
                              {leader?.name ?? "Unknown leader"}
                              {deck ? ` · ${deck.name}` : ""}
                            </span>
                          </div>
                          <div className="history-rounds" data-testid="history-rounds">
                            <span>
                              Rounds <strong>{match.roundsWon}–{match.roundsLost}</strong>
                            </span>
                            <span>
                              High <strong>{match.highestRoundPower}</strong>
                            </span>
                          </div>
                          <div className="history-when" data-testid="history-when">
                            <span>{formatDate(match.finishedAt ?? match.startedAt)}</span>
                            <small>{duration(match)}</small>
                          </div>
                        </article>
                      );
                    })
                  ) : (
                    <div className="ledger-empty">
                      <CalendarDays size={24} strokeWidth={1.2} />
                      <strong>No matches on record.</strong>
                      <p>Finish a table and the result will appear here.</p>
                    </div>
                  )}
                </div>
              </section>

              <section className="paper-panel profile-cards" aria-labelledby="top-cards-heading">
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">Most trusted</p>
                    <h2 id="top-cards-heading">Top cards</h2>
                  </div>
                  <span className="ledger-stamp">
                    <Crown size={13} />
                    By plays
                  </span>
                </div>
                <div data-testid="top-cards">
                  {stats && stats.topCards.length > 0 ? (
                    stats.topCards.map((entry) => (
                      <TopCard key={entry.cardId} entry={entry} />
                    ))
                  ) : (
                    <div className="ledger-empty">
                      <Sparkles size={24} strokeWidth={1.2} />
                      <strong>No card data yet.</strong>
                      <p>Every card you play writes a line in this ledger.</p>
                    </div>
                  )}
                </div>
              </section>
            </div>

            {noMatches ? (
              <p className="profile-footnote">
                This ledger fills as you play. Open a table from Play, or clone a
                preset deck from the cabinet first.
              </p>
            ) : null}
          </>
        ) : null}
      </main>
    </div>
  );
}
