import { useCallback, useEffect, useRef, useState } from "react";
import {
  beginPairing,
  cancelPairing,
  confirmPairing,
  dayWord,
  getHousehold,
  joinPairing,
  pairingState,
  renameDevice,
  scanPairCode,
  syncNow,
  todayIso,
  unpairDevice,
} from "../api";
import type { HouseholdView, PairingOffer, PairingState, Peer, SharedCounts, SyncOutcome } from "../types";
import CameraCapture from "../components/CameraCapture";
import Info from "../components/Info";
import { Field, Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import { useCameraRoute } from "../lib/camera";
import "./Data.css";

interface Props {
  onBack: () => void;
}

/**
 * Which devices share this kitchen, how the last sync went, and what crosses.
 *
 * What is shared is the kitchen: the pots, the recipes behind them, the packs
 * on the shelf, the vessels on the scale. What is never shared is the eating.
 */
export default function Household(p: Props) {
  const [view, setView] = useState<HouseholdView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [naming, setNaming] = useState(false);
  const [pasted, setPasted] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [offer, setOffer] = useState<PairingOffer | null>(null);
  const [pair, setPair] = useState<PairingState | null>(null);
  const [agreed, setAgreed] = useState<string | null>(null);
  /*
    One device shows a code and one reads it, and this screen is both. `joining`
    is the scanning half: there is no offer to withdraw, because this device is
    dialling rather than listening, but the six digits and the two buttons that
    follow are identical — so the polling effect below watches this as well.
  */
  const [joining, setJoining] = useState(false);
  /*
    The lens that reads the other device's code, held in the hash so Android's
    Back shuts it and leaves the device list standing. It has a key of its own
    so that no other screen's lens opens alongside it.
  */
  const pairCam = useCameraRoute("pair-code");

  const load = useCallback(async () => {
    try {
      const h = await getHousehold();
      setView(h);
      setName((n) => (n === "" ? h.device.name : n));
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  /*
    Leaving the screen has to withdraw the offer.

    On Android the way out of here is the system back gesture, which unmounts
    the screen without going near the cancel button — so without this the
    backend would keep listening for a device to pair, with the code no longer
    on any screen. A ref rather than the state value because the cleanup below
    runs once, on unmount, and closes over whatever `offer` was at mount.
  */
  const offerLive = useRef(false);
  useEffect(() => { offerLive.current = offer !== null || joining; }, [offer, joining]);
  useEffect(
    () => () => { if (offerLive.current) cancelPairing().catch(() => {}); },
    [],
  );

  // Poll only while a QR is on screen. The offer expires on its own, so a
  // forgotten screen stops asking rather than holding a socket open all day.
  const poll = useRef<number | null>(null);
  useEffect(() => {
    if (offer === null && !joining) return;
    // An answer already on its way when pairing ended must not overwrite what
    // was said about how it ended.
    let live = true;
    const tick = async () => {
      try {
        const s = await pairingState();
        if (!live) return;
        setPair(s);
        if (s.stage === "paired") {
          setOffer(null);
          setJoining(false);
          await load();
        }
        /*
          Both of these take the sheet down, and taking it down is what makes
          the sentence a problem: `failed` carries a `detail` explaining what
          went wrong, the sheet was the only thing on screen that could have
          shown it, and it has just been unmounted. So the detail is moved into
          the banner on the way past.
        */
        if (s.stage === "failed") {
          setError(s.detail);
          setOffer(null);
          setJoining(false);
        }
        if (s.stage === "expired") {
          setOffer(null);
          setJoining(false);
          setError(
            "That code ran out before the other device joined. Show a fresh one and try again.",
          );
        }
      } catch (e) {
        if (!live) return;
        setError(String(e));
        setOffer(null);
        setJoining(false);
      }
    };
    tick();
    poll.current = window.setInterval(tick, 1000);
    return () => {
      live = false;
      if (poll.current !== null) window.clearInterval(poll.current);
    };
  }, [offer, joining, load]);

  async function rename() {
    const n = name.trim();
    if (n === "") return setError("Give this device a name the rest of the house will recognise.");
    setRenaming(true);
    try {
      await renameDevice(n);
      await load();
      setError(null);
      setNaming(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setRenaming(false);
    }
  }

  function stopNaming() {
    setNaming(false);
    setName(view?.device.name ?? "");
    setError(null);
  }

  async function startPairing() {
    setError(null);
    setPair({ stage: "waiting" });
    try {
      setOffer(await beginPairing());
    } catch (e) {
      setError(String(e));
      setPair(null);
    }
  }

  async function stopPairing() {
    try { await cancelPairing(); } catch { /* nothing to stop is not an error */ }
    setOffer(null);
    setJoining(false);
    setPair(null);
  }

  /*
    Dial the household whose code we hold. `joining` is what starts the polling
    loop, and it is set AFTER the command returns rather than before, which
    mirrors `startPairing` and is not tidiness: the backend resets the pairing
    stage as part of starting an attempt, so a poll that got in first could read
    the stage left behind by the LAST attempt — an expiry or a failure from
    minutes ago — and abandon this one before it had begun.
  */
  async function join(payload: string) {
    setError(null);
    setPair({ stage: "waiting" });
    try {
      await joinPairing(payload);
      setJoining(true);
    } catch (e) {
      setError(String(e));
      setJoining(false);
      setPair(null);
    }
  }

  /*
    The scanning half. `scanPairCode` reads one frame and refuses a code that is
    not one of ours with a sentence, so by the time `joinPairing` is called the
    payload is known to be a TrackIt code rather than a poster on a wall. The
    camera closes before the dialling starts: there is nothing left to point it
    at, and a lens left open behind a dialogue is a privacy failure rather than
    an untidiness.
  */
  async function readCode(dataBase64: string) {
    pairCam.closeCam();
    try {
      const seen = await scanPairCode(dataBase64);
      if (seen.payload === null) {
        setError(
          seen.trouble ??
            "No code was found in that frame. Show the code on the other device and hold " +
              "the camera steady over it.",
        );
        return;
      }
      await join(seen.payload);
    } catch (e) {
      setError(String(e));
      setJoining(false);
      setPair(null);
    }
  }

  async function answer(matches: boolean, digits: string) {
    try {
      await confirmPairing(matches);
      if (matches) setAgreed(digits);
      if (!matches) {
        /*
          "Pairing stopped" is true without a second call. Saying no takes the
          offer down on the Rust side, after the answer has gone to the other
          device — cancelling from here as well raced the worker for a verdict
          it had not picked up yet, and when this side won, the other device sat
          out its whole two minutes waiting for an answer that never came.
        */
        setOffer(null);
        setJoining(false);
        setPair(null);
        setError(
          "Pairing stopped. The device that answered is not the one showing those digits — " +
            "somebody else on this network tried to join.",
        );
      }
    } catch (e) {
      setError(String(e));
    }
  }

  async function forget(peer: Peer) {
    if (
      !window.confirm(
        `Unpair “${peer.name}”?\n\nThis device stops syncing with it. The food and recipes ` +
          `that device already has stay on it — there is no server to reach back through. ` +
          `If you have a third device, tell it separately.`,
      )
    ) return;
    try {
      await unpairDevice(peer.device_id);
      await load();
    } catch (e) {
      setError(String(e));
    }
  }

  async function runSync() {
    setSyncing(true);
    try {
      await syncNow();
      await load();
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setSyncing(false);
    }
  }

  const peers = view?.peers ?? [];
  const shared = view?.shared ?? null;
  const pairing = offer !== null || joining;
  const last = view?.last ?? [];
  /** Under its own device, when the name says which one it was. Two devices can share a name. */
  const outcomeOf = (peer: Peer): SyncOutcome | null => {
    const named = last.filter((o) => o.peer_name === peer.name);
    return named.length === 1 && peers.filter((x) => x.name === peer.name).length === 1 ? named[0] : null;
  };
  const placed = new Set(peers.map(outcomeOf));
  const loose = last.filter((o) => !placed.has(o));

  const alone = view !== null && peers.length === 0;
  const sharedPanel = shared && <Shared n={shared} alone={alone} />;
  const pairPanel = (
    <Panel
      className="devs__more"
      title={alone ? "Nothing else in the house yet" : "Pair another device"}
      note={
        alone
          ? "Pair a phone to share pots and recipes. One device shows a code and the other scans it. Both then show six digits to compare."
          : "One device shows a code and the other scans it. Both then show six digits to compare."
      }
    >
      <div className="devs__pair">
        <button type="button" className={`key${alone ? " key--main" : ""}`} onClick={startPairing}>
          Show a code
        </button>
        <button type="button" className="key" onClick={pairCam.openCam}>Scan a code</button>
      </div>
      <form className="fields" onSubmit={(e) => {
        e.preventDefault();
        const typed = pasted.trim();
        if (typed === "") return;
        setPasted("");
        void join(typed);
      }}>
        <Field label="Paste a code" hint="When there is no camera to scan it with." tall group>
          <input className="field" value={pasted} onChange={(e) => setPasted(e.target.value)}
            placeholder="trackit-household-1|…" aria-label="Paste a code" enterKeyHint="go"
            autoCapitalize="off" autoCorrect="off" spellCheck={false} />
          {pasted.trim() !== "" && <button type="submit" className="key">Pair</button>}
        </Field>
      </form>
    </Panel>
  );

  if (pairing) {
    return (
      <div className="screen">
        <ScreenHead title="Pair a device" onBack={p.onBack} />
        {error && <p className="alert" role="alert">{error}</p>}
        <Pairing offer={offer} state={pair} agreed={agreed} onAnswer={answer} onCancel={stopPairing} />
      </div>
    );
  }

  return (
    <div className="screen screen--wide">
      <ScreenHead title="Your devices" onBack={p.onBack} />

      {error && <p className="alert" role="alert" key={error} ref={intoView}>{error}</p>}

      {pairCam.open && (
        <CameraCapture scanKind="pair" onCapture={readCode} onCancel={pairCam.closeCam} />
      )}

      {view === null && !error && (
        <div aria-busy="true" aria-label="Loading your devices">
          <div className="skel" style={{ width: "40%" }} />
          <div className="skel" style={{ width: "70%" }} />
        </div>
      )}

      <div className="devs">
        <div className="devs__col">
          {view && (naming ? (
            <div className="fields">
              <Field label="What other devices call this one" tall>
                <input className="field" value={name} autoFocus disabled={renaming}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void rename();
                    if (e.key === "Escape") stopNaming();
                  }}
                  placeholder="Mac in the kitchen" aria-label="What the household calls this device" />
              </Field>
              <div className="key-row devs__keys">
                <button type="button" className="key key--main" onClick={rename} disabled={renaming}>
                  {renaming ? "Renaming…" : "Rename"}
                </button>
                <button type="button" className="key" onClick={stopNaming} disabled={renaming}>Cancel</button>
              </div>
            </div>
          ) : (
            <div className="devs__me">
              <div>
                <h2 className="devs__name">{view.device.name}</h2>
                <p className="panel__note">This device, by the name the others see.</p>
              </div>
              <button type="button" className="key key--sm" onClick={() => setNaming(true)}>Rename</button>
            </div>
          ))}

          {view && peers.length > 0 && (
            <Panel
              title={`${peers.length} other device${peers.length === 1 ? "" : "s"}`}
              note="How long since each was in touch with this one."
              action={
                <button type="button" className="key" onClick={runSync} disabled={syncing} aria-busy={syncing}>
                  {syncing ? "Syncing…" : "Sync now"}
                </button>
              }
            >
              <div className="devs__axis tnum" aria-hidden>
                {MARKS.map((m) => <span key={m.label} style={{ left: `${apart(m.mins) * 100}%` }}>{m.label}</span>)}
              </div>
              <ul>
                {peers.map((peer) => (
                  <Device key={peer.device_id} peer={peer} outcome={outcomeOf(peer)} onUnpair={() => forget(peer)} />
                ))}
              </ul>
              {view.queued > 0 && (
                <p className="note devs__queued">
                  {view.queued} change{view.queued === 1 ? "" : "s"} here{" "}
                  {view.queued === 1 ? "has" : "have"} not reached every device yet.
                </p>
              )}
            </Panel>
          )}

          {loose.length > 0 && (
            <Panel title="Last sync" sub={peers.length > 0} note={sentence(when(loose[0].at))}>
              <div className="lines">
                {loose.map((o) => (
                  <div className="devs__loose" key={o.peer_name + o.at}><b>{o.peer_name}</b><Outcome o={o} /></div>
                ))}
              </div>
            </Panel>
          )}
        </div>

        {alone ? <>{pairPanel}{sharedPanel}</> : <>{sharedPanel}{pairPanel}</>}
      </div>
    </div>
  );
}

/** Brings a message about something pressed far down the page into view. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

const DAY = 24 * 60;
const MARKS = [
  { label: "Now", mins: 0 },
  { label: "1 hour", mins: 60 },
  { label: "1 day", mins: DAY },
  { label: "1 week", mins: 7 * DAY },
  { label: "1 month", mins: 30 * DAY },
];

/**
 * How far along the track a time ago stands, from 0 (now) to 1 (three months
 * and beyond). Logarithmic, or everything under a day would share one spot.
 */
function apart(mins: number): number {
  return Math.min(1, Math.log1p(Math.max(0, mins)) / Math.log1p(90 * DAY));
}

/**
 * One device, and how far it has drifted. One never synced has no mark at all:
 * the pairing exists and nothing has come through it, which is not the same as
 * a long time ago.
 */
function Device({ peer, outcome, onUnpair }: { peer: Peer; outcome: SyncOutcome | null; onUnpair: () => void }) {
  const mins = peer.last_seen_at === null ? NaN : (Date.now() - new Date(peer.last_seen_at).getTime()) / 60000;
  return (
    <li className="devs__peer">
      <div className="devs__head">
        <span>
          <span className="line__name">{peer.name}</span>
          <span className="line__sub">{seenLine(peer)}</span>
        </span>
        <button type="button" className="key key--sm key--danger" onClick={onUnpair} aria-label={`Unpair ${peer.name}`}>
          Unpair
        </button>
      </div>
      <div className={`devs__track${Number.isNaN(mins) ? " is-never" : ""}`} aria-hidden>
        {!Number.isNaN(mins) && <i style={{ width: `${apart(mins) * 100}%` }} />}
      </div>
      {outcome && <Outcome o={outcome} />}
    </li>
  );
}

function Outcome({ o }: { o: SyncOutcome }) {
  return o.ok ? <p className="panel__note">{o.detail}</p> : <p className="alert" role="status">{o.detail}</p>;
}

/**
 * What crosses to the other devices and what stops here, item by item.
 *
 * The left mark is this device and the right one the others. No count stands on
 * the right, because this device does not know what the others hold, and none
 * beside the diary: counting it here would be the first step to publishing it.
 */
function Shared({ n, alone }: { n: SharedCounts; alone: boolean }) {
  const crosses: { name: string; sub?: string; count?: number }[] = [
    { name: "Pots you have going", count: n.pots },
    { name: "Recipes", count: n.recipes },
    { name: "Foods off packs", count: n.foods },
    { name: "Supplements", count: n.supplements },
    { name: "Bowls and bottles", count: n.vessels_and_bottles },
    { name: "Helpings out of a shared pot", sub: "How much came out, and when" },
  ];
  const stays: { name: string; sub?: string }[] = [
    { name: "Your diary", sub: "Every entry, and what it was worth" },
    { name: "Your profile" },
    { name: "Your targets" },
  ];
  return (
    <Panel
      title="What is shared"
      className="devs__share"
      action={
        <Info title="What is shared">
          <p>Your kitchen is shared: pots, recipes, foods off packs, supplements, bowls and bottles.</p>
          <p>
            Helpings out of a shared pot travel too: how much came out and when, so the pot says the
            same thing on both devices. Not what it was worth to you.
          </p>
          <p>
            Your diary, profile and targets never leave this device. Two people can eat from one pot
            and keep two separate diaries.
          </p>
        </Info>
      }
    >
      <table className={`share${alone ? " share--alone" : ""}`}>
        <tbody>
          <tr className="share__group">
            <th scope="rowgroup" colSpan={2}>Shared with your household</th>
            <td><span className="share__ends"><span>This device</span><span>Others</span></span></td>
          </tr>
          {crosses.map((x) => (
            <tr key={x.name}>
              <th scope="row">{x.name}{x.sub && <small>{x.sub}</small>}</th>
              <td className="share__n fig">{x.count}</td>
              <td><span className="share__way" aria-hidden /></td>
            </tr>
          ))}
        </tbody>
        <tbody className="share__kept">
          <tr className="share__group"><th scope="rowgroup" colSpan={3}>Never leaves this device</th></tr>
          {stays.map((x) => (
            <tr key={x.name}>
              <th scope="row" colSpan={2}>{x.name}{x.sub && <small>{x.sub}</small>}</th>
              <td><span className="share__way" aria-hidden /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

/**
 * Pairing, given the whole screen. Waiting is quiet: a code to point a camera
 * at. Confirming is the loudest thing in the app, because getting the six
 * digits wrong lets a stranger into the kitchen.
 */
function Pairing(p: {
  /** The code this device is showing, or null on the device that scanned one. */
  offer: PairingOffer | null;
  state: PairingState | null;
  /** The digits this device has said match, while the other one has yet to answer. */
  agreed: string | null;
  onAnswer: (matches: boolean, digits: string) => void;
  onCancel: () => void;
}) {
  if (p.state?.stage === "confirming") {
    const { digits, peer_name } = p.state;
    if (p.agreed === digits) {
      return (
        <section className="pairing">
          <h2 className="pairing__ask">Now answer on the other device</h2>
          <p className="pairing__digits">{digits}</p>
          <p className="note" role="status">
            You said these match. Nothing is paired until <b>{peer_name}</b> says so too.
          </p>
        </section>
      );
    }
    return (
      <section className="pairing">
        <h2 className="pairing__ask">Do these match?</h2>
        <p className="pairing__digits">{digits}</p>
        <p className="note">
          Look for the same six digits on <b>{peer_name}</b>. If they are not the same, don’t pair.
        </p>
        <div className="pairing__keys">
          <button type="button" className="key key--main" onClick={() => p.onAnswer(true, digits)}>They match</button>
          <button type="button" className="key key--danger" onClick={() => p.onAnswer(false, digits)}>They do not match</button>
        </div>
      </section>
    );
  }

  if (p.offer === null) {
    return (
      <section className="pairing">
        <h2 className="pairing__ask">Talking to the other device</h2>
        <p className="note">Code read. Both screens will show six digits to compare.</p>
        <div className="pairing__keys">
          <button type="button" className="key" onClick={p.onCancel}>Cancel</button>
        </div>
      </section>
    );
  }

  // Redrawn by the poll above, once a second.
  const left = Math.max(0, Math.round((new Date(p.offer.expires_at).getTime() - Date.now()) / 1000));
  return (
    <section className="pairing">
      <h2 className="pairing__ask">Scan this on the other device</h2>
      {/*
        Drawn in Rust, because the payload is hashed into the handshake as exact
        bytes on both sides. The string is this app's own backend output and
        holds nothing but a viewBox, a rect and a path.
      */}
      <div className="pairing__code" dangerouslySetInnerHTML={{ __html: p.offer.svg }} />
      <div className="pairing__left">
        <span>This code runs out in</span>
        <b className="fig">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</b>
        <i aria-hidden><i style={{ width: `${Math.min(1, left / 120) * 100}%` }} /></i>
      </div>
      <p className="note">
        On the other device, press “Scan a code” and point it here. Both will then show six digits to
        compare. The code stays on your network.
      </p>
      <div className="pairing__keys">
        <button type="button" className="key" onClick={p.onCancel}>Cancel</button>
      </div>
    </section>
  );
}

function seenLine(peer: Peer): string {
  return peer.last_seen_at === null ? "Paired, not synced yet" : `Last synced ${when(peer.last_seen_at)}`;
}

function when(instant: string): string {
  const then = new Date(instant);
  if (Number.isNaN(then.getTime())) return "at an unknown time";
  const mins = Math.round((Date.now() - then.getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  return dayWord(todayIso(then));
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
