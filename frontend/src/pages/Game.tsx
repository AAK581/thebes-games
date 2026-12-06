/**
 * Game — a single game's page: the sandboxed player (or the quarantine
 * interstitial), the description, and the on-chain facts rail.
 */
import { useEffect, useState } from "react";
import { gameBySlug, type Game } from "../data";
import { emergencyFreeze, getGame, isFavorite, openReview, report, toggleFavorite } from "../registry";
import { PlayerShell, RatingChip } from "../components";
import { spriteURI } from "../cover";
import type { MemphisAuth } from "../useMemphis";

export default function GamePage({
  slug,
  auth,
  isCurator,
  onRequestSignIn,
}: {
  slug: string;
  auth: MemphisAuth;
  /** Shows the emergency-freeze control (display only; the backend re-checks). */
  isCurator: boolean;
  onRequestSignIn: () => void;
}) {
  // undefined = loading, null = not found. Prefer the chain; on a network
  // error (e.g. the registry isn't deployed yet) fall back to the mock.
  const [game, setGame] = useState<Game | null | undefined>(undefined);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let alive = true;
    if (reload === 0) setGame(undefined);
    getGame(slug)
      .then((g) => {
        if (alive) setGame(g);
      })
      .catch(() => {
        if (alive) setGame(gameBySlug(slug) ?? null);
      });
    return () => {
      alive = false;
    };
  }, [slug, reload]);

  const token = auth.session?.session_token_hex;
  const [fav, setFav] = useState(false);
  const [favCount, setFavCount] = useState(0);
  const [reportMsg, setReportMsg] = useState("");
  // Emergency freeze: an explicit two-step (open the form, give a reason,
  // confirm) — it takes the game down for everyone at once.
  const [freezing, setFreezing] = useState(false);
  const [freezeReason, setFreezeReason] = useState("");
  const [freezeBusy, setFreezeBusy] = useState(false);
  // Curator review of a quarantined vault game: a one-hour ticket.
  // ticket null = a canister-hosted game (served by its own canister, no ticket).
  const [review, setReview] = useState<{ ticket: string | null; expires: Date | null } | null>(null);
  const [reviewMsg, setReviewMsg] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  useEffect(() => {
    setReview(null);
    setReviewMsg("");
  }, [slug, token]);
  useEffect(() => {
    if (game) setFavCount(game.favorites);
  }, [game]);
  useEffect(() => {
    if (token && game) isFavorite(token, game.slug).then(setFav).catch(() => {});
    else setFav(false);
  }, [token, game]);

  if (game === undefined) {
    return (
      <div className="emptystate">
        <img className="pixelglyph" src={spriteURI("scarab")} alt="" />
        <p>Loading from the chain…</p>
      </div>
    );
  }

  if (!game) {
    return (
      <div className="emptystate">
        <img className="pixelglyph" src={spriteURI("eye")} alt="" />
        <p>
          No game answers to that name. <a href="#/">Back to the shelves.</a>
        </p>
      </div>
    );
  }

  const quarantined = game.status === "quarantined";
  const g = game; // narrowed to Game past the guards

  async function toggleFav() {
    if (!token) return onRequestSignIn();
    try {
      const now = await toggleFavorite(token, g.slug);
      setFav(now);
      setFavCount((c) => c + (now ? 1 : -1));
    } catch (e) {
      setReportMsg(e instanceof Error ? e.message : String(e));
    }
  }

  async function doReport() {
    if (!token) return onRequestSignIn();
    const reason = window
      .prompt("Why report this game? (stolen, malware, harassment, other)")
      ?.trim();
    if (!reason) return;
    setReportMsg("reporting…");
    try {
      await report(token, g.slug, reason);
      setReportMsg("Reported — thank you. Curators review at the threshold.");
    } catch (e) {
      setReportMsg("Couldn't report: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  async function startReview() {
    if (!token) return onRequestSignIn();
    setReviewBusy(true);
    setReviewMsg("");
    try {
      setReview(await openReview(token, g.slug));
    } catch (e) {
      setReviewMsg("Couldn't open a review: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setReviewBusy(false);
    }
  }

  async function doFreeze() {
    if (!token) return onRequestSignIn();
    const reason = freezeReason.trim();
    if (!reason) return;
    setFreezeBusy(true);
    setReportMsg("freezing…");
    try {
      const caseId = await emergencyFreeze(token, g.slug, reason);
      setReportMsg(`Frozen — case #${caseId} is open for a curator vote on the Log page.`);
      setFreezing(false);
      setFreezeReason("");
      setReload((n) => n + 1);
    } catch (e) {
      setReportMsg("Couldn't freeze: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setFreezeBusy(false);
    }
  }

  return (
    <>
      <p className="crumb">
        <a href="#/">← shelves</a>
      </p>

      <div className="gamepage">
        <div>
          <header className="head">
            <h1>{game.title}</h1>
            <p className="tagline">{game.tagline}</p>
          </header>

          {quarantined ? (
            <div className="interstitial">
              <h2>Under curator review</h2>
              <p>
                This game is quarantined while curators review it —
                case&nbsp;#{game.caseId}. It was either reported past the
                community threshold or frozen by a curator; two curator votes
                decide whether it returns or is delisted.
              </p>
              <p>
                Every action in the case is public on the{" "}
                <a href="#/log">transparency log</a>. If the reports are not
                substantiated, the game returns exactly as it was.
              </p>
              {isCurator && !review && (
                <div className="reviewgate">
                  {game.vaultSlug ? (
                    <>
                      <p className="hint">
                        You're a curator: you can load the game to judge it.
                        It runs only in the sandboxed player below, never
                        standalone, through a link that works for one hour.
                      </p>
                      <button onClick={() => void startReview()} disabled={reviewBusy}>
                        {reviewBusy ? "opening…" : "Review this game"}
                      </button>
                    </>
                  ) : (
                    <p className="hint">
                      You're a curator. This game is hosted on its own canister,
                      which keeps serving it during the review —{" "}
                      <button className="quiet" onClick={() => setReview({ ticket: null, expires: null })}>
                        load it in the sandboxed player
                      </button>
                      .
                    </p>
                  )}
                  {reviewMsg && <p className="hint">{reviewMsg}</p>}
                </div>
              )}
            </div>
          ) : (
            <PlayerShell
              game={game}
              auth={auth}
              onRequestSignIn={onRequestSignIn}
            />
          )}

          {quarantined && isCurator && review && (
            <>
              <p className="hint reviewnote">
                Curator review of case&nbsp;#{game.caseId}
                {review.expires
                  ? ` — this link works until ${review.expires.toLocaleTimeString()}.`
                  : "."}{" "}
                Plays aren't counted. Vote on the case at the{" "}
                <a href="#/log">curator desk</a>.
              </p>
              <PlayerShell
                game={game}
                auth={auth}
                onRequestSignIn={onRequestSignIn}
                review={{ ticket: review.ticket }}
              />
            </>
          )}

          {g.shotUrls && g.shotUrls.length > 0 && (
            <ShotGallery urls={g.shotUrls} title={g.title} />
          )}

          <div className="prose">
            {paragraphsOf(game.description).map((para, i) => (
              <p key={i}>{para}</p>
            ))}
          </div>
        </div>

        <aside className="facts">
          <dl>
            <dt>creator</dt>
            <dd>{g.owner}</dd>
            <dt>updated</dt>
            <dd>{g.updated}</dd>
            {g.sizeMB > 0 && (
              <>
                <dt>size</dt>
                <dd>{g.sizeMB.toFixed(1)} MB</dd>
              </>
            )}
            <dt>plays</dt>
            <dd>{g.plays}</dd>
            <dt>favorites</dt>
            <dd>★ {favCount}</dd>
          </dl>
          <div className="chiprow">
            {g.tags.map((t) => (
              <span key={t} className="chip">
                {t}
              </span>
            ))}
            <RatingChip rating={g.rating} />
          </div>
          <div className="factactions">
            <button className="quiet" onClick={() => void toggleFav()}>
              {fav ? "★ favorited" : "☆ favorite"}
            </button>
            <button className="quiet report" onClick={() => void doReport()}>
              ⚑ report
            </button>
            {isCurator && !quarantined && !freezing && (
              <button className="quiet report" onClick={() => setFreezing(true)}>
                ⛔ emergency freeze
              </button>
            )}
          </div>
          {isCurator && freezing && !quarantined && (
            <form
              className="freezeform"
              onSubmit={(e) => {
                e.preventDefault();
                void doFreeze();
              }}
            >
              <p className="hint">
                Takes <strong>{g.title}</strong> down for everyone now and opens
                a case for a curator vote. Your name and reason go on the public
                log.
              </p>
              <input
                value={freezeReason}
                onChange={(e) => setFreezeReason(e.target.value)}
                placeholder="reason (e.g. malware, stolen game)"
                aria-label="Reason for the emergency freeze"
                maxLength={200}
                disabled={freezeBusy}
              />
              <div className="row">
                <button type="submit" disabled={freezeBusy || !freezeReason.trim()}>
                  {freezeBusy ? "freezing…" : "Freeze now"}
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setFreezing(false);
                    setFreezeReason("");
                  }}
                  disabled={freezeBusy}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
          {reportMsg && <p className="hint">{reportMsg}</p>}
        </aside>
      </div>
    </>
  );
}

/**
 * A description is plain text typed into a textarea, and HTML collapses every
 * newline into a space — so what the creator wrote as paragraphs arrived as
 * one wall of text. Blank lines separate paragraphs; single newlines inside a
 * paragraph survive via `white-space: pre-line` on .prose p.
 */
export function paragraphsOf(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p !== "");
}

/** The creator's screenshots: a strip of thumbnails, click to open one full
    size. Kept below the player — you came to play, not to browse stills. */
function ShotGallery({ urls, title }: { urls: string[]; title: string }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      <div className="shotstrip">
        {urls.map((u, i) => (
          <button
            key={u}
            type="button"
            className="shotthumb"
            onClick={() => setOpen(i)}
            aria-label={`${title} screenshot ${i + 1} of ${urls.length}`}
          >
            <img src={u} alt="" loading="lazy" />
          </button>
        ))}
      </div>
      {open !== null && (
        <div
          className="shotveil"
          role="dialog"
          aria-modal="true"
          aria-label={`${title} screenshot ${open + 1}`}
          onClick={() => setOpen(null)}
        >
          <img src={urls[open]} alt="" />
          <button className="shotclose" type="button" aria-label="close">
            ×
          </button>
        </div>
      )}
    </>
  );
}
