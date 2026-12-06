/**
 * MemphisGate — the sign-in strip for a Memphis-authenticated app.
 *
 * Signed out: a name field plus a "Sign in with passkey" button. An existing
 * name signs in; a new one asks before creating it. Creating shows a 12-word
 * recovery phrase to write down first, then registers this device's passkey
 * and that phrase together (Memphis refuses a one-factor identity). A device
 * that lost its passkey can sign in with the name and the phrase instead.
 *
 * Signed in: the identity and a sign-out button.
 */
import { useEffect, useState } from "react";
import type { MemphisAuth } from "./useMemphis";
import { setUsername, usernameCheck, type UsernameCheck } from "./registry";

/**
 * The gaming-handle picker. The Memphis name above is an IDENTITY; this is
 * the public byline games and the mod log credit — unique across the site,
 * enforced on-chain (the availability hint here is UX; set_username is the
 * guarantee).
 */
function UsernameField({
  token,
  username,
  onUsernameChange,
}: {
  token: string;
  username: string | null | undefined;
  onUsernameChange: (u: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [avail, setAvail] = useState<UsernameCheck | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  // Prefill once the current handle loads (undefined = still loading).
  useEffect(() => {
    if (typeof username === "string") setDraft(username);
  }, [username]);

  const unchanged =
    typeof username === "string" &&
    draft.trim().toLowerCase() === username.toLowerCase();

  // Debounced live availability — a public query, cheap and non-binding.
  useEffect(() => {
    const d = draft.trim();
    setAvail(null);
    if (!d || unchanged) return;
    const t = setTimeout(() => {
      usernameCheck(d).then(setAvail).catch(() => setAvail(null));
    }, 500);
    return () => clearTimeout(t);
  }, [draft, unchanged]);

  async function save() {
    const d = draft.trim();
    if (!d) return;
    setSaving(true);
    setMsg("");
    try {
      await setUsername(token, d);
      onUsernameChange(d);
      setMsg("saved — your games and log entries now credit it");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  if (username === undefined) {
    return <p className="hint">gaming handle: checking…</p>;
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving && draft.trim() && !unchanged) void save();
      }}
    >
      <label htmlFor="gate-username">Gaming handle</label>
      <input
        id="gate-username"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="ShadowFox"
        maxLength={20}
      />
      <button type="submit" disabled={saving || !draft.trim() || unchanged}>
        {saving ? "saving…" : username ? "Change" : "Claim it"}
      </button>
      {avail && !unchanged && (
        <p className="hint">
          {avail.state === "free" && "free — nobody has it"}
          {avail.state === "taken" && "taken — someone beat you to it"}
          {avail.state === "invalid" && avail.reason}
        </p>
      )}
      {msg && <p className="hint">{msg}</p>}
      <p className="hint">
        The public name on your games and in the transparency log — one holder
        per handle, held on-chain. Your identity name above stays private to
        sign-in.
      </p>
    </form>
  );
}

export default function MemphisGate({
  auth,
  username,
  onUsernameChange,
}: {
  auth: MemphisAuth;
  /** Chosen handle: string = set, null = none, undefined = loading. */
  username: string | null | undefined;
  onUsernameChange: (u: string) => void;
}) {
  const [name, setName] = useState("");
  const [copied, setCopied] = useState(false);
  const [wroteItDown, setWroteItDown] = useState(false);
  const [usePhrase, setUsePhrase] = useState(false);
  const [phraseInput, setPhraseInput] = useState("");

  // A fresh phrase must be acknowledged afresh.
  useEffect(() => setWroteItDown(false), [auth.createPhrase]);

  if (auth.signedIn) {
    const anchorHex = auth.session?.anchor_id_hex || "";
    const token = auth.session?.session_token_hex || "";
    return (
      <section className="panel memphis">
        <h2>Identity — Memphis passkey</h2>
        <p className="who">
          signed in as <strong>{auth.displayName}</strong>
          {auth.session?.display_tag && (
            <span className="tag"> #{auth.session.display_tag}</span>
          )}
        </p>
        <UsernameField
          token={token}
          username={username}
          onUsernameChange={onUsernameChange}
        />
        {anchorHex && (
          <p className="hint">
            anchor id{" "}
            <code title={anchorHex}>
              {anchorHex.slice(0, 8)}…{anchorHex.slice(-8)}
            </code>{" "}
            <button
              className="quiet"
              onClick={() => {
                void navigator.clipboard.writeText(anchorHex).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                });
              }}
            >
              {copied ? "copied" : "copy"}
            </button>{" "}
            — your public on-chain identifier (an id, not a secret).
          </p>
        )}
        <button onClick={() => void auth.signOut()} disabled={auth.busy}>
          {auth.busy ? "signing out…" : "Sign out"}
        </button>
      </section>
    );
  }

  // The recovery phrase comes FIRST: no identity exists until the person has
  // written it down. The words live only in this component's state and leave
  // it the moment the identity is created or the attempt is cancelled.
  if (auth.pendingCreate && auth.createPhrase) {
    return (
      <section className="panel memphis">
        <h2>First: your recovery phrase</h2>
        <p className="who">
          For <strong>{auth.pendingCreate}</strong>
        </p>
        <p className="hint">
          Write these 12 words down and keep them somewhere safe. They are one
          of the keys to this identity, and the only one that does not live on
          a device. Memphis cannot show them to you again.
        </p>
        <ol className="phrase">
          {auth.createPhrase.split(/\s+/).map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ol>
        <label className="check">
          <input
            type="checkbox"
            checked={wroteItDown}
            onChange={(e) => setWroteItDown(e.target.checked)}
            disabled={auth.busy}
          />{" "}
          I have written the phrase down
        </label>
        <div className="row">
          <button
            onClick={() => void auth.finishCreate()}
            disabled={auth.busy || !wroteItDown}
          >
            {auth.busy ? "waiting for your passkey…" : "Continue — create my passkey"}
          </button>
          <button className="secondary" onClick={auth.cancelCreate} disabled={auth.busy}>
            Cancel
          </button>
        </div>
        {auth.busy && auth.progress && <p className="hint">{auth.progress}</p>}
        {auth.error && <p className="error">{auth.error}</p>}
      </section>
    );
  }

  // A name with no identity yet is not an error — confirm, then register.
  // The two steps exist so a mistyped name cannot silently mint a second
  // identity (and a second passkey) for you.
  if (auth.pendingCreate) {
    return (
      <section className="panel memphis">
        <h2>Identity — Memphis passkey</h2>
        <p className="who">
          No identity exists for <strong>{auth.pendingCreate}</strong> yet.
        </p>
        <div className="row">
          <button onClick={() => void auth.confirmCreate()} disabled={auth.busy}>
            Create it
          </button>
          <button
            className="secondary"
            onClick={auth.cancelCreate}
            disabled={auth.busy}
          >
            Use a different name
          </button>
        </div>
        {auth.error && <p className="error">{auth.error}</p>}
        <p className="hint">
          A new identity has two keys: a passkey on this device, and a 12-word
          recovery phrase you write down — shown next, before anything is
          created. The phrase gets you back in if you lose this device.
        </p>
      </section>
    );
  }

  if (usePhrase) {
    const n = name.trim();
    const words = phraseInput.trim().split(/\s+/).filter(Boolean).length;
    return (
      <section className="panel memphis">
        <h2>Sign in with your recovery phrase</h2>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (!n || words !== 12) return;
            const full = n.endsWith(".thebes") ? n : `${n}.thebes`;
            void auth
              .signInWithPhrase(full, phraseInput)
              .then(() => {
                setPhraseInput("");
                setUsePhrase(false);
              })
              .catch(() => {});
          }}
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="yourname.thebes"
            aria-label="Memphis name"
            autoComplete="username"
          />
          <textarea
            value={phraseInput}
            onChange={(e) => setPhraseInput(e.target.value)}
            placeholder="the 12 words, in order"
            aria-label="Recovery phrase"
            rows={3}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          <div className="row">
            <button type="submit" disabled={auth.busy || !n || words !== 12}>
              {auth.busy ? "signing in…" : "Sign in"}
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setPhraseInput("");
                setUsePhrase(false);
              }}
              disabled={auth.busy}
            >
              Back to passkey
            </button>
          </div>
        </form>
        {auth.busy && auth.progress && <p className="hint">{auth.progress}</p>}
        {auth.error && <p className="error">{auth.error}</p>}
        <p className="hint">
          For a device without your passkey. Anyone holding these words can sign
          in as you — type them only on a device you trust.
        </p>
      </section>
    );
  }

  return (
    <section className="panel memphis">
      <h2>Identity — Memphis passkey</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const n = name.trim();
          if (!n) return;
          // The client requires the `.thebes` suffix; append it rather than
          // making the user learn that from a thrown error.
          const full = n.endsWith(".thebes") ? n : `${n}.thebes`;
          void auth.signIn(full).catch(() => {});
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="yourname.thebes"
          aria-label="Memphis name"
          autoComplete="username webauthn"
        />
        <button type="submit" disabled={auth.busy || !name.trim()}>
          {auth.busy ? "checking…" : "Sign in with passkey"}
        </button>
      </form>
      {auth.error && <p className="error">{auth.error}</p>}
      <p className="hint">
        <button className="quiet" onClick={() => setUsePhrase(true)} disabled={auth.busy}>
          Lost your device? Sign in with your recovery phrase
        </button>
      </p>
      <p className="hint">
        Names end in <code>.thebes</code> (added for you) with a 3–32
        character stem of <code>a-z 0-9 -</code>. An existing name signs in;
        a new one asks before registering. Requires the app to be served
        from the gateway — passkeys do not work on localhost.
      </p>
    </section>
  );
}
