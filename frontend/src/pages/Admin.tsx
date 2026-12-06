/**
 * Admin — the curators' desk ("Admin" in the owner's nav, "Curate" in any
 * other curator's). Lists the current curators (the public list_curators
 * query) and appoints new ones — any curator may — by resolving someone to
 * their Memphis anchor three ways — gaming handle, .thebes identity name, or a
 * pasted anchor id — then add_curator with the tag shown for confirmation. The
 * lookup is EXPLICIT (not a guess-and-fall-back) so a gaming handle "kareem"
 * is never confused with the identity "kareem.thebes".
 *
 * The visibility gate here is cosmetic — anyone can read the bundle and call
 * the endpoints directly. The real checks live on-chain: add_curator verifies
 * the caller is a curator. This page only decides what to SHOW, never what is
 * allowed.
 */
import { useEffect, useState } from "react";
import type { MemphisAuth } from "../useMemphis";
import type { Role } from "../App";
import { resolveAnchorByName, displayTagOf } from "../useMemphis";
import {
  addCurator,
  adoptableGames,
  anchorForUsername,
  listCurators,
  openCases,
  removeCurator,
  type Curator,
  type OpenCase,
} from "../registry";

type Mode = "handle" | "identity" | "anchor";

type Resolved = {
  label: string;
  kind: Mode;
  anchor: Uint8Array;
  tag: string;
};

const MODES: { key: Mode; label: string; placeholder: string }[] = [
  { key: "handle", label: "Gaming handle", placeholder: "ShadowFox" },
  { key: "identity", label: "Identity name", placeholder: "kareem.thebes" },
  { key: "anchor", label: "Anchor id", placeholder: "64 hex chars from their identity drawer" },
];

/** Parse a hex anchor id (whitespace tolerated); null if not 32 clean bytes. */
function parseAnchorHex(hex: string): Uint8Array | null {
  const clean = hex.replace(/\s|^0x/gi, "").toLowerCase();
  if (clean.length !== 64 || /[^0-9a-f]/.test(clean)) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export default function Admin({
  auth,
  role,
  onRequestSignIn,
}: {
  auth: MemphisAuth;
  /** null = the curator/owner check is still in flight. */
  role: Role | null;
  onRequestSignIn: () => void;
}) {
  const isOwner = role === "owner";
  const isCurator = role === "owner" || role === "curator";
  const token = auth.session?.session_token_hex;
  const [mode, setMode] = useState<Mode>("handle");
  const [name, setName] = useState("");
  const [found, setFound] = useState<Resolved | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [cases, setCases] = useState<OpenCase[]>([]);
  const [adoptable, setAdoptable] = useState(0);
  /** null = still loading (a failed load sets curatorsErr instead). */
  const [curators, setCurators] = useState<Curator[] | null>(null);
  const [curatorsErr, setCuratorsErr] = useState("");
  // Removal is two-step: pick a row (confirming), then confirm.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removeMsg, setRemoveMsg] = useState("");
  const myHex = auth.session?.anchor_id_hex?.toLowerCase() ?? "";

  function loadCurators() {
    listCurators()
      .then((cs) => {
        setCurators(cs);
        setCuratorsErr("");
      })
      .catch((e) => setCuratorsErr(e instanceof Error ? e.message : String(e)));
  }

  useEffect(() => {
    if (!isCurator) return;
    loadCurators();
    openCases()
      .then((cs) => setCases(cs.filter((c) => c.resolved === null)))
      .catch(() => setCases([]));
    if (isOwner) {
      adoptableGames()
        .then((gs) => setAdoptable(gs.length))
        .catch(() => setAdoptable(0));
    }
  }, [isCurator, isOwner]);

  // Resolve exactly the way the owner chose — no guessing across kinds.
  async function lookUp() {
    setBusy(true);
    setMsg("");
    setFound(null);
    const q = name.trim();
    try {
      if (mode === "anchor") {
        const anchor = parseAnchorHex(q);
        if (!anchor) {
          setMsg("that isn't a valid anchor id — expected 64 hex characters");
          return;
        }
        setFound({ label: `${q.slice(0, 8)}…`, kind: "anchor", anchor, tag: displayTagOf(anchor) });
      } else if (mode === "handle") {
        const a = await anchorForUsername(q);
        if (a) setFound({ label: q, kind: "handle", anchor: a, tag: displayTagOf(a) });
        else setMsg(`no one has the gaming handle "${q}" — they pick one in the identity drawer`);
      } else {
        // identity name — resolveAnchorByName adds .thebes and validates.
        const r = await resolveAnchorByName(q);
        if (r) setFound({ label: r.name, kind: "identity", anchor: r.anchor, tag: r.tag });
        else setMsg("no identity by that name — a first sign-in here registers it");
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function appoint() {
    if (!token || !found) return;
    setBusy(true);
    setMsg("");
    try {
      await addCurator(token, found.anchor);
      setMsg(`${found.label} is a curator now — publicly logged`);
      setFound(null);
      setName("");
      loadCurators();
    } catch (e) {
      setMsg("couldn't appoint: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  async function doRemove(c: Curator) {
    if (!token) return;
    const label = c.handle ?? `#${c.tag}`;
    setBusy(true);
    setRemoveMsg("");
    try {
      const r = await removeCurator(token, c.anchor);
      setRemoveMsg(
        "removed" in r
          ? `${label} is no longer a curator — publicly logged`
          : `you back removing ${label}: ${r.pending} of 2 curators so far — publicly logged`
      );
      setConfirming(null);
      loadCurators();
    } catch (e) {
      setRemoveMsg("couldn't remove: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  const foundHex = found ? toHex(found.anchor) : "";
  const alreadyCurator = !!found && !!curators?.some((c) => toHex(c.anchor) === foundHex);

  if (!auth.signedIn) {
    return (
      <>
        <h1 className="pagetitle">Admin</h1>
        <p className="pagelede">
          Sign in to continue.{" "}
          <button className="quiet" onClick={onRequestSignIn}>
            Sign in
          </button>
        </p>
      </>
    );
  }

  if (role === null) {
    return (
      <>
        <h1 className="pagetitle">Admin</h1>
        <p className="pagelede">Checking with the registry…</p>
      </>
    );
  }

  if (!isCurator) {
    return (
      <>
        <h1 className="pagetitle">Admin</h1>
        <p className="pagelede">
          This desk is for curators. The backend checks every call against the
          curator list, so there is nothing here for anyone else — every action
          it can take lands in the <a href="#/log">public log</a> anyway.
        </p>
      </>
    );
  }

  return (
    <>
      <h1 className="pagetitle">{isOwner ? "Admin" : "Curate"}</h1>
      <p className="pagelede">
        {isOwner ? "The platform owner's desk" : "The curators' desk"}.
        Everything done here is an on-chain call checked against your anchor
        and recorded in the <a href="#/log">transparency log</a>.
      </p>

      <section className="panel">
        <h2>Curators</h2>
        {curatorsErr ? (
          <p className="hint">couldn't load the curator list: {curatorsErr}</p>
        ) : curators === null ? (
          <p className="hint">loading…</p>
        ) : (
          <>
            <table className="logtable curators">
              <thead>
                <tr>
                  <th>curator</th>
                  <th>tag</th>
                  <th>anchor id</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {curators.map((c) => {
                  const hex = toHex(c.anchor);
                  // The owner can't be removed; a curator can't back their
                  // own removal (the owner's self row is the owner row).
                  const removable = !c.owner && hex !== myHex;
                  const verb = isOwner
                    ? "Remove"
                    : c.removalBackers > 0
                      ? "Back removal"
                      : "Propose removal";
                  return (
                    <tr key={hex}>
                      <td className="why">
                        {c.handle ?? <span className="hint">no gaming handle yet</span>}
                        {c.owner && <span className="chip gold">owner</span>}
                        {hex === myHex && !c.owner && <span className="chip">you</span>}
                        {c.removalBackers > 0 && (
                          <span className="chip caution">removal {c.removalBackers} of 2</span>
                        )}
                      </td>
                      <td className="actor">#{c.tag}</td>
                      <td className="actor" title={hex}>
                        {hex.slice(0, 8)}…{hex.slice(-4)}
                      </td>
                      <td className="rowaction">
                        {removable &&
                          (confirming === hex ? (
                            <span className="row">
                              <button onClick={() => void doRemove(c)} disabled={busy}>
                                {busy ? "…" : `${verb}?`}
                              </button>
                              <button
                                className="secondary"
                                onClick={() => setConfirming(null)}
                                disabled={busy}
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              className="quiet"
                              onClick={() => {
                                setConfirming(hex);
                                setRemoveMsg("");
                              }}
                              disabled={busy}
                            >
                              {verb}
                            </button>
                          ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {removeMsg && <p className="hint">{removeMsg}</p>}
            <p className="hint">
              {curators.length === 1 && isOwner
                ? "Only you so far. "
                : `${curators.length} curators. `}
              This list is public — anyone can read it from the backend, the
              same as the <a href="#/log">log</a> of what curators do.{" "}
              {isOwner
                ? "You can remove any curator at once."
                : "A curator is removed when two curators back it (the owner can remove at once); the owner can't be removed."}
            </p>
          </>
        )}
      </section>

      <section className="panel">
        <h2>Appoint a curator</h2>
        <div className="row modepick">
          {MODES.map((m) => (
            <button
              key={m.key}
              className={m.key === mode ? "" : "secondary"}
              aria-pressed={m.key === mode}
              onClick={() => {
                setMode(m.key);
                setFound(null);
                setMsg("");
              }}
            >
              {m.label}
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !busy) void lookUp();
          }}
        >
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setFound(null);
            }}
            placeholder={MODES.find((m) => m.key === mode)!.placeholder}
            aria-label={`Look up by ${mode}`}
          />
          <button type="submit" disabled={busy || !name.trim()}>
            {busy && !found ? "looking up…" : "Look up"}
          </button>
        </form>
        {found && (
          <div className="row">
            <p>
              found <strong>{found.label}</strong>
              <span className="tag"> #{found.tag}</span> (
              {found.kind === "handle"
                ? "gaming handle"
                : found.kind === "identity"
                  ? "identity name"
                  : "anchor id"}
              ){alreadyCurator
                ? " — already a curator."
                : " — check the tag with them before appointing."}
            </p>
            {!alreadyCurator && (
              <button onClick={() => void appoint()} disabled={busy}>
                {busy ? "appointing…" : "Appoint as curator"}
              </button>
            )}
          </div>
        )}
        {msg && <p className="hint">{msg}</p>}
        <p className="hint">
          Pick how you're identifying them — a <strong>gaming handle</strong>,
          their <code>.thebes</code> <strong>identity name</strong>, or a
          pasted <strong>anchor id</strong> (they copy it from their identity
          drawer). Choosing the kind avoids a handle like "kareem" being
          mistaken for the identity "kareem.thebes". All three resolve to the
          same anchor the tag confirms. Any curator can appoint, and the log
          shows who appointed whom. Curators vote on reported games at the
          desk on the <a href="#/log">Log</a> page; a case resolves at 2 votes.
        </p>
      </section>

      <section className="panel">
        <h2>Open cases</h2>
        {cases.length === 0 ? (
          <p className="hint">
            No open cases. When a game is reported past the threshold or
            frozen, vote on it at the <a href="#/log">curator desk</a>. To
            freeze a game yourself, use the button on its page.
          </p>
        ) : (
          <p>
            {cases.length} open {cases.length === 1 ? "case" : "cases"} —{" "}
            {cases.map((c) => c.slug).join(", ")} — vote at the{" "}
            <a href="#/log">curator desk</a>.
          </p>
        )}
        {isOwner && adoptable > 0 && (
          <p className="hint">
            {adoptable} unowned house {adoptable === 1 ? "listing" : "listings"}{" "}
            waiting — adopt from <a href="#/mine">Mine</a> to edit{" "}
            {adoptable === 1 ? "it" : "them"}.
          </p>
        )}
      </section>
    </>
  );
}
