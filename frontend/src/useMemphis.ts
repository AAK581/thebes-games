/**
 * useMemphis — Memphis passkey sign-in, over the proven
 * `window.MemphisPasskey` client (the vendored `passkey.js` loaded by a
 * script tag in index.html).
 *
 * Memphis is Thebes' identity layer — the substrate's Internet Identity
 * equivalent — living at canister 921. A passkey (WebAuthn) sign-in
 * yields a session with a stable anchor id and a display tag; the client
 * persists it in localStorage, so a refresh keeps you signed in.
 *
 * NOTE ON LOCAL DEV: passkey.js pins the WebAuthn relying-party id to
 * `memphis.mercaturaforum.com`, so sign-in only works when the page is
 * served from that origin (i.e. after `thebes-deploy deploy`, at
 * /_/raw/<cid>/index.html). On localhost the browser refuses the
 * credential — the rest of the app still works.
 */
import { useCallback, useEffect, useState } from "react";

export interface MemphisSession {
  name: string;
  anchor_id_hex: string;
  session_token_hex: string;
  expires_at_ns: number;
  display_tag: string;
}

/** One factor of a registration, as passkey.js builds it. */
type Factor = { credential_id: Uint8Array };

type Passkey = {
  // Signs an EXISTING name in; an unregistered name throws
  // `NameNotRegistered` rather than silently minting an identity for a typo.
  // (Its `confirmCreate` option registers ONE factor, which live Memphis now
  // refuses — see `finishCreate` for how an identity is created.)
  signInOrRegister: (name: string) => Promise<MemphisSession>;
  signInWithRecoveryPhrase: (name: string, phrase: string) => Promise<MemphisSession>;
  loadSession: () => MemphisSession | null;
  signOut: () => Promise<void>;
  // Public name registry (Memphis queries; no session needed).
  lookupAnchor: (name: string) => Promise<Uint8Array | null>;
  validateName: (name: string) => string;
  // The multi-factor registration ceremony (Memphis INV-MEM-1).
  hasCapability: (name: string) => Promise<boolean>;
  beginRegistrationChallenge: () => Promise<Uint8Array>;
  buildDeviceFactor: (challenge: Uint8Array, label: string) => Promise<Factor>;
  buildRecoveryFactor: (challenge: Uint8Array, phrase: string) => Promise<Factor>;
  registerWithFactors: (name: string, factors: Factor[]) => Promise<MemphisSession>;
  forgetUnregisteredPasskeys: (credentialIds: Uint8Array[]) => Promise<number>;
  onProgress: (cb: ((text: string) => void) | null) => void;
};

type Recovery = { generatePhrase: () => Promise<string> };

function recovery(): Recovery {
  const r = (window as unknown as { MemphisRecovery?: Recovery }).MemphisRecovery;
  if (!r) {
    throw new Error(
      "The recovery module did not load, so a new identity cannot be created safely."
    );
  }
  return r;
}

function pk(): Passkey {
  const p = (window as unknown as { MemphisPasskey?: Passkey }).MemphisPasskey;
  if (!p) {
    throw new Error(
      "passkey.js not loaded — check the <script src=\"./passkey.js\"> tag in index.html"
    );
  }
  return p;
}

/** The 4-hex-char public tag Memphis derives from an anchor (its last 2 bytes). */
export function displayTagOf(anchor: Uint8Array): string {
  return Array.from(anchor.slice(-2), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Resolve a registered Memphis name to its anchor id — the public
 * `anchor_for_name` query, via passkey.js. Returns null when no identity has
 * claimed the name; throws (with a readable reason) on a malformed name.
 * The anchor id is public — it's the identifier roles are granted to, the
 * substrate's analogue of showing a user their IC principal.
 */
export async function resolveAnchorByName(
  name: string
): Promise<{ name: string; anchor: Uint8Array; tag: string } | null> {
  const n = name.trim().toLowerCase();
  const full = n.endsWith(".thebes") ? n : `${n}.thebes`;
  const valid = pk().validateName(full);
  const anchor = await pk().lookupAnchor(valid);
  return anchor ? { name: valid, anchor, tag: displayTagOf(anchor) } : null;
}

// Treat a session as gone slightly BEFORE its true expiry, so we never hand a
// token to a publish that will out-live it mid-upload (a large game takes
// minutes). `expires_at_ns` is nanoseconds; JS time is ms.
const EXPIRY_SKEW_MS = 60_000;

function msUntilExpiry(s: MemphisSession | null): number {
  if (!s || !s.expires_at_ns) return Infinity; // no expiry info → don't force-out
  return s.expires_at_ns / 1e6 - EXPIRY_SKEW_MS - Date.now();
}

function isExpired(s: MemphisSession | null): boolean {
  return msUntilExpiry(s) <= 0;
}

export interface MemphisAuth {
  session: MemphisSession | null;
  signedIn: boolean;
  /** Short human label for the signed-in identity. */
  displayName: string;
  /** Sign in. An unregistered name sets `pendingCreate` instead of erroring. */
  signIn: (name: string) => Promise<void>;
  /**
   * Name awaiting create confirmation — set when `signIn` found no
   * identity for it. Show a confirm affordance and call `confirmCreate`.
   */
  pendingCreate: string | null;
  /**
   * Start creating the `pendingCreate` identity: generates its recovery phrase
   * (sets `createPhrase`). Nothing exists on-chain yet.
   */
  confirmCreate: () => Promise<void>;
  /**
   * The 12-word recovery phrase for the identity being created — shown to the
   * person to write down BEFORE any passkey or identity exists.
   */
  createPhrase: string | null;
  /** The phrase is written down: run the passkey prompt(s) and register. */
  finishCreate: () => Promise<void>;
  /** Abandon the pending create (and forget its phrase). */
  cancelCreate: () => void;
  /** Sign in with the recovery phrase instead of a passkey (lost device). */
  signInWithPhrase: (name: string, phrase: string) => Promise<void>;
  /** What a slow step is waiting on, from passkey.js; "" when idle. */
  progress: string;
  signOut: () => Promise<void>;
  busy: boolean;
  error: string | undefined;
}

export function useMemphis(): MemphisAuth {
  const [session, setSession] = useState<MemphisSession | null>(null);
  const [pendingCreate, setPendingCreate] = useState<string | null>(null);
  const [createPhrase, setCreatePhrase] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [progress, setProgress] = useState("");

  useEffect(() => {
    try {
      pk().onProgress(setProgress);
      return () => pk().onProgress(null);
    } catch {
      return undefined; // passkey.js not present — no progress text
    }
  }, []);

  // Restore an existing session on mount — but only if it hasn't lapsed. A
  // stale token from yesterday must NOT show as signed-in (the backend would
  // reject the publish with "not signed in" while the UI insists you're on).
  useEffect(() => {
    try {
      const s = pk().loadSession();
      if (s && !isExpired(s)) {
        setSession(s);
      } else if (s) {
        // Lapsed — clear the stored token so it doesn't resurface on reload.
        pk().signOut().catch(() => {});
      }
    } catch {
      /* passkey.js not present yet — leave signed out */
    }
  }, []);

  // Auto sign-out the moment the live session lapses, so the UI flips to
  // signed-out on its own instead of failing the next action.
  useEffect(() => {
    if (!session) return;
    const ms = msUntilExpiry(session);
    if (ms <= 0) {
      setSession(null);
      return;
    }
    if (ms === Infinity) return; // no expiry info
    const timer = setTimeout(() => setSession(null), ms);
    return () => clearTimeout(timer);
  }, [session]);

  const signIn = useCallback(async (name: string) => {
    setBusy(true);
    setError(undefined);
    setPendingCreate(null);
    try {
      // Existing name → WebAuthn assertion. Unregistered name → the client
      // throws `NameNotRegistered` on purpose, so a typo cannot silently
      // create a second identity. Surface it as a confirmable intent.
      setSession(await pk().signInOrRegister(name));
    } catch (e) {
      const code = (e as { code?: string })?.code;
      const requested = (e as { nameRequested?: string })?.nameRequested;
      if (code === "NameNotRegistered") {
        setPendingCreate(requested || name);
        return; // not an error — awaiting confirmation
      }
      setError(e instanceof Error ? e.message : String(e));
      throw e;
    } finally {
      setBusy(false);
    }
  }, []);

  // Creating an identity follows the Memphis connect page's ceremony. Live
  // Memphis refuses a one-factor identity (INV-MEM-1), so a new identity is
  // this device's passkey AND a recovery phrase — plus a second passkey where
  // Memphis does not yet list `signup_two_factors`. The phrase is generated and
  // shown FIRST, so no identity exists until the person has written it down;
  // all factors share one registration challenge and land in one `register`.
  const confirmCreate = useCallback(async () => {
    if (!pendingCreate) return;
    setError(undefined);
    try {
      setCreatePhrase(await recovery().generatePhrase());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [pendingCreate]);

  const finishCreate = useCallback(async () => {
    const name = pendingCreate;
    const phrase = createPhrase;
    if (!name || !phrase) return;
    setBusy(true);
    setError(undefined);
    // Each passkey is saved on the device the moment it is made; Memphis learns
    // of it only at the final register. If the attempt stops before that, or
    // Memphis refuses it, the passkey would linger in the password manager
    // opening nothing — so ask the device to drop what this attempt minted.
    const minted: Uint8Array[] = [];
    let submitted = false;
    try {
      const p = pk();
      const twoFactors = await p.hasCapability("signup_two_factors");
      const challenge = await p.beginRegistrationChallenge();
      const factors: Factor[] = [];
      const device = await p.buildDeviceFactor(challenge, name);
      minted.push(device.credential_id);
      factors.push(device);
      if (!twoFactors) {
        const backup = await p.buildDeviceFactor(challenge, `${name} (backup)`);
        minted.push(backup.credential_id);
        factors.push(backup);
      }
      factors.push(await p.buildRecoveryFactor(challenge, phrase));
      submitted = true;
      setSession(await p.registerWithFactors(name, factors));
      setPendingCreate(null);
      setCreatePhrase(null);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      const refused = (e as { registrationRefused?: boolean })?.registrationRefused;
      if ((!submitted || refused) && minted.length) {
        const dropped = await pk()
          .forgetUnregisteredPasskeys(minted)
          .catch(() => 0);
        setError(
          `Nothing was created. ${
            dropped === minted.length
              ? "The passkey saved during this attempt has been removed."
              : "A passkey saved during this attempt opens nothing; you can delete it from your device's passkey list."
          } (${why})`
        );
      } else {
        // Not yet submitted with nothing minted (e.g. the prompt was dismissed),
        // or submitted and the answer was lost — the identity may exist; signing
        // in with the name finishes it.
        setError(why);
      }
    } finally {
      setBusy(false);
      setProgress("");
    }
  }, [pendingCreate, createPhrase]);

  const cancelCreate = useCallback(() => {
    setPendingCreate(null);
    setCreatePhrase(null);
    setError(undefined);
  }, []);

  const signInWithPhrase = useCallback(async (name: string, phrase: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const words = phrase.trim().toLowerCase().split(/\s+/).join(" ");
      setSession(await pk().signInWithRecoveryPhrase(name, words));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      throw e;
    } finally {
      setBusy(false);
      setProgress("");
    }
  }, []);

  const signOut = useCallback(async () => {
    setBusy(true);
    try {
      await pk().signOut(); // revokes the session on-canister, best effort
    } catch {
      /* best-effort; clear locally regardless */
    } finally {
      setSession(null);
      setBusy(false);
    }
  }, []);

  const live = !!session && !isExpired(session);
  return {
    session: live ? session : null,
    signedIn: live,
    displayName: live ? session!.name || session!.display_tag || "" : "",
    signIn,
    pendingCreate,
    confirmCreate,
    createPhrase,
    finishCreate,
    cancelCreate,
    signInWithPhrase,
    progress,
    signOut,
    busy,
    error,
  };
}
