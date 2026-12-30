import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  backupStatus,
  changeBackupPassphrase,
  disableLogEncryption,
  enableLogEncryption,
  removeSealedBackup,
  restoreBackup,
  sealBackupNow,
  setAutoReseal,
} from "../api";
import type { BackupStatus, RestoreOutcome } from "../types";
import Info from "../components/Info";
import { Field, Line, Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import Sheet from "../components/Sheet";
import { useAnnounce } from "../components/UndoBar";
import { fileSize } from "../lib/fileSize";
import { useHashSheetValue } from "../lib/hashSheet";
import "./Data.css";

interface Props {
  onBack: () => void;
  /** The whole log has been replaced, so anything already read from it is stale. */
  onRestored: () => void;
}

/** A stored ISO instant as a date somebody would say out loud. */
function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * What the phone's keystore is holding the key in, said rather than claimed.
 *
 * Four sentences and no fifth. The temptation here is to reassure — "your key
 * is safe in secure hardware" — on a phone that quietly handed back a software
 * key, and a screen that does that once cannot be trusted about anything else
 * on it.
 */
function keystoreLine(s: BackupStatus): string {
  if (!s.keystore.available || !s.keystore_holds_key) {
    return (
      s.keystore.note ??
      "You’ll be asked for the passphrase each time."
    );
  }
  switch (s.keystore.hardware) {
    case "strongbox":
      return "Its key is held in a separate security chip.";
    case "tee":
      return "Its key is held in secure hardware.";
    case "software":
      return "Its key is held in software on this phone.";
    default:
      return "Its key is held by Android's keystore.";
  }
}

/**
 * Encryption, and the one file that may leave this phone.
 *
 * Android only: SQLCipher is compiled into the Android build alone and Google's
 * Auto Backup exists nowhere else.
 *
 * The copy is truthful rather than reassuring. It says what the app does NOT do
 * alongside what it does, and the two consents, setting a passphrase and making
 * a file eligible to leave, are two keys because they are two decisions.
 *
 * It opens on where the log is: here, in the sealed copy, and with Google, with
 * the line between two of them drawn only as far as it is known to be true. Then
 * the one thing to do next, and the rest.
 */
export default function Backup(p: Props) {
  const [s, setS] = useState<BackupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [pass, setPass] = useState("");
  const [confirm, setConfirm] = useState("");
  const [current, setCurrent] = useState("");
  const [disablePass, setDisablePass] = useState("");
  const [restorePass, setRestorePass] = useState("");
  const [restored, setRestored] = useState<RestoreOutcome | null>(null);
  /** The passphrase is in, and replacing the log has been asked for once. */
  const [sure, setSure] = useState(false);
  /** What is being done with the log, in the hash so Android's Back shuts it. */
  const doing = useHashSheetValue("do");
  const announce = useAnnounce();
  // It was pressed from further down the page than where the outcome is said.
  useEffect(() => {
    if (restored !== null) document.getElementById("restored")?.scrollIntoView({ block: "center" });
  }, [restored]);

  // However a sheet is shut, no passphrase stays behind in it.
  useEffect(() => {
    if (doing.value !== null) return;
    setPass("");
    setConfirm("");
    setCurrent("");
    setDisablePass("");
    setRestorePass("");
    setSure(false);
    setError(null);
  }, [doing.value]);

  const load = useCallback(async () => {
    try {
      setS(await backupStatus());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  /**
   * Every key on this page goes through here.
   *
   * Argon2id is roughly a second and a half of deliberate, memory-hard work, so
   * without a busy state the phone looks frozen. The passphrase fields are
   * cleared on success and only on success, so a refusal does not make somebody
   * type it again.
   */
  async function run(name: string, f: () => Promise<BackupStatus>, done: string, clear?: () => void) {
    setBusy(name);
    setError(null);
    try {
      setS(await f());
      clear?.();
      doing.closeIf(name);
      announce({ message: done });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  function doEnable() {
    if (!pass) {
      setError("Enter a recovery passphrase.");
      return;
    }
    if (pass !== confirm) {
      setError("The two passphrases don’t match.");
      return;
    }
    void run("enable", () => enableLogEncryption(pass, confirm), "The log is encrypted", () => {
      setPass("");
      setConfirm("");
    });
  }

  function doChange() {
    if (!current) {
      setError("Enter the current passphrase.");
      return;
    }
    if (!pass) {
      setError("Enter a new passphrase.");
      return;
    }
    if (pass !== confirm) {
      setError("The new passphrases don’t match.");
      return;
    }
    void run("change", () => changeBackupPassphrase(current, pass, confirm), "Passphrase changed", () => {
      setCurrent("");
      setPass("");
      setConfirm("");
    });
  }

  function doDisable() {
    if (!disablePass) {
      setError("Enter the current passphrase to stop encrypting.");
      return;
    }
    void run("disable", () => disableLogEncryption(disablePass), "Stopped encrypting the log", () => setDisablePass(""));
  }

  async function doRestore() {
    if (!restorePass) {
      setError("Enter the recovery passphrase.");
      return;
    }
    setBusy("restore");
    setError(null);
    try {
      setRestored(await restoreBackup(restorePass));
      p.onRestored();
      setRestorePass("");
      setSure(false);
      doing.closeIf("restore");
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  if (s !== null && !s.supported) {
    return (
      <div className="screen">
        <ScreenHead title="Backup" onBack={p.onBack} />
        <div className="empty">
          <h3>Android only</h3>
          <p>On a desktop, copy the log file yourself.</p>
        </div>
      </div>
    );
  }

  const sealed = s?.sealed_bytes ?? null;
  const working = busy !== null;
  /*
    A sealed copy beside an empty log is a phone Google has just filled, and
    restoring comes before anything else: sealing first would write the empty
    log over the only copy of the full one.
  */
  const next = s === null || restored !== null ? null
    : s.restore_available ? "restore"
      : !s.encrypted ? "encrypt"
        : sealed === null ? "seal"
          : s.stale ? "reseal"
            : null;

  const trouble = error && <p className="alert" role="alert" key={error} ref={intoView}>{error}</p>;
  const seal = () => run("seal", sealBackupNow, "Copy sealed");
  const open = (what: string) => () => { setError(null); doing.show(what); };

  const encryptForm = (
    <form onSubmit={(e) => { e.preventDefault(); if (!working) doEnable(); }}>
      <p className="note">Nothing can reset the passphrase. Pick one you’ll still have in a year.</p>
      <div className="fields">
        <Secret label="Recovery passphrase" fresh value={pass} onChange={setPass} />
        <Secret label="The same passphrase again" fresh value={confirm} onChange={setConfirm} />
      </div>
      {trouble && <div className="vault__trouble">{trouble}</div>}
      {/* Says what it does, not "Save": this rewrites the database. */}
      <button type="submit" className="key key--main key--wide vault__go" disabled={working}>
        {busy === "enable" ? "Encrypting the log…" : "Set the passphrase and encrypt the log"}
      </button>
    </form>
  );

  return (
    <div className="screen">
      <ScreenHead title="Backup" onBack={p.onBack} />

      {doing.value === null && next !== "encrypt" && trouble}

      {s === null && (error ? (
        <button type="button" className="key" onClick={load}>Try again</button>
      ) : (
        <div aria-busy="true" aria-label="Reading the state of the log">
          <div className="skel" style={{ width: "60%" }} />
          <div className="skel" />
        </div>
      ))}

      {s && (
        <ol aria-label="Where the log is">
          <Place
            has
            to={sealed === null || s.restore_available ? "none" : s.stale ? "part" : "whole"}
            name={<span className="vault__state">{s.encrypted ? "Encrypted" : "Not encrypted"}</span>}
            info={
              <Info title="Encrypting the log">
                <p>
                  Unencrypted, the log is an ordinary database file. Anything that can already read
                  this app's private storage can read it. On a phone with a screen lock, the phone's
                  own storage encryption is what protects it.
                </p>
                <p>
                  Encrypting it takes a recovery passphrase: the key is held by this phone's keystore
                  so the app can open the log without asking you, and if the phone ever loses that key
                  the passphrase is the only thing left that can get the log back. Nothing can reset
                  it.
                </p>
                <p>
                  Your passphrase is wrapped around a copy of the key, in the sealed file and in a file
                  beside the database, so a new phone with only the passphrase can still open a copy.
                </p>
                <p>
                  Changing the passphrase changes what opens the log straight away. A copy sealed
                  before still opens with the old one until you seal a fresh copy; so does any copy
                  already carried somewhere else.
                </p>
                <p>
                  Turning encryption off needs the current passphrase and rewrites the log as an
                  ordinary file. The encrypted one is renamed and kept, not deleted. Encrypting does
                  not upload anything.
                </p>
              </Info>
            }
          >
            <p>The log on this phone, {s.logged_entries.toLocaleString()} {s.logged_entries === 1 ? "entry" : "entries"}.</p>
            {s.encrypted && <p>{keystoreLine(s)}</p>}
          </Place>

          <Place
            has={sealed !== null}
            to={sealed === null || s.over_quota ? "none" : "part"}
            name="The sealed copy"
            figure={sealed === null ? "None yet" : fileSize(sealed)}
            info={
              <Info title="The sealed copy">
                <p>
                  One file: an encrypted copy of your log. It is sealed on this phone, with a
                  passphrase you choose, before anything can pick it up. Google carries that file
                  into your own Google account and cannot read it. The passphrase is never sent
                  anywhere, and is not kept on this phone either.
                </p>
                <p>
                  Sealing writes that file into the folder Android is allowed to carry. Until you do,
                  nothing about your log is eligible to leave this phone.
                </p>
                <p>
                  Sealing does not upload; only Google's backup service does that. Deleting the
                  copy removes it from this phone; whatever Google has already taken is Google's to
                  expire, and this app cannot reach it.
                </p>
                <p>
                  No photos are kept to carry, and the reference food database is not carried: it is
                  already inside the app.
                </p>
                {s.sealed_dir && (
                  <p>The file lives at {s.sealed_dir}/trackit-backup.tkb, and nothing else in that folder travels.</p>
                )}
              </Info>
            }
          >
            {sealed === null ? (
              <p>Nothing can leave this phone until you seal a copy.</p>
            ) : (
              <>
                <p>
                  {s.sealed_at !== null ? `Sealed ${when(s.sealed_at)}.` : "Sealed."}
                  {s.stale ? " The log has moved on since, or the passphrase has." : ""}
                </p>
                {s.plain_bytes !== null && <p>The log inside it was {fileSize(s.plain_bytes)} before compression.</p>}
                <div className={`vault__size${s.over_quota ? " is-over" : ""}`} aria-hidden>
                  <i style={{ width: `${Math.min(1, sealed / s.quota_bytes) * 100}%` }} />
                  {s.over_quota && <b style={{ left: `${(s.quota_bytes / sealed) * 100}%` }} />}
                </div>
                <p>Auto Backup limit {fileSize(s.quota_bytes)}</p>
              </>
            )}
          </Place>

          <Place
            has={false}
            name="Google’s backup"
            info={
              <Info title="What Google's backup actually does">
                <p>
                  It only runs if Backup by Google One is switched on in this phone's own settings.
                  TrackIt cannot switch it on and cannot tell whether it is.
                </p>
                <p>
                  It runs on the system's schedule: roughly once a day, while the phone is
                  charging, idle and on Wi-Fi. Not when you ask.
                </p>
                <p>
                  It carries at most {fileSize(s.quota_bytes)} for one app. Over that, Android stops
                  backing the app up and tells nobody.
                </p>
                <p>
                  On Android 9 and later Google encrypts the backup again with your device PIN. This
                  app does not rely on that: the file is already sealed with your passphrase before
                  Google sees it. And TrackIt is never told that an upload happened.
                </p>
              </Info>
            }
          >
            {s.over_quota ? (
              <p className="alert" role="status">
                Over Google’s {fileSize(s.quota_bytes)} limit, so no copy is leaving this phone.
              </p>
            ) : (
              <p>It can carry the sealed copy but can’t read it, and this app is never told when it has.</p>
            )}
            <p>Needs Backup by Google One switched on in Android settings. Runs about once a day.</p>
          </Place>
        </ol>
      )}

      {restored !== null && (
        <Panel id="restored" title="Log restored" figure={restored.entries.toLocaleString()} unit={restored.entries === 1 ? "entry" : "entries"}>
          <p className="note">
            Restored from the copy sealed {when(restored.sealed_at)}. The old log is kept at{" "}
            {restored.superseded_path}.
            {restored.replaced_earlier_superseded ? " An older kept copy was removed." : ""}
          </p>
          <p className="note vault__after">
            If the old phone is still around, unpair it in Your devices before syncing.
          </p>
        </Panel>
      )}

      {next === "restore" && (
        <Panel title="Restore your log">
          <p className="note">
            Nothing is logged on this phone yet, and there is a sealed copy of a log here. Restoring
            replaces this log. The current one is kept, not deleted.
          </p>
          <button type="button" className="key key--main key--wide vault__go" disabled={working} aria-haspopup="dialog"
            onClick={open("restore")}>
            Restore from the sealed copy
          </button>
        </Panel>
      )}
      {next === "encrypt" && <Panel title="Encrypt the log">{encryptForm}</Panel>}
      {(next === "seal" || next === "reseal") && (
        <Panel title={next === "seal" ? "Seal a copy" : "The copy is behind"}>
          <p className="note">
            {next === "seal"
              ? "One encrypted file, sealed with your recovery passphrase. Sealing does not upload it."
              : "A fresh copy replaces the one here and opens with the passphrase you have now."}
          </p>
          <button type="button" className="key key--main key--wide vault__go" disabled={working} onClick={seal}>
            {busy === "seal" ? "Sealing…" : next === "seal" ? "Seal a copy Google may carry" : "Seal a fresh copy"}
          </button>
        </Panel>
      )}

      {s && (s.encrypted || sealed !== null || s.superseded_path) && (
        <Panel title="Keys and copies">
          <div className="lines">
            {next === "restore" && !s.encrypted && (
              <Line name="Encrypt the log" sub="Takes a recovery passphrase."
                control={<Do word="Encrypt" busy={working} onClick={open("enable")} />} />
            )}
            {s.encrypted && sealed !== null && next !== "reseal" && (
              <Line name="Seal a fresh copy" sub="Replaces the one here."
                control={
                  <button type="button" className="key key--sm" disabled={working} onClick={seal}>
                    {busy === "seal" ? "Sealing…" : "Seal"}
                  </button>
                } />
            )}
            {s.encrypted && sealed !== null && (
              <Line name="Re-seal on its own" sub="Once the log has moved on."
                control={
                  <span className="keys" role="group" aria-label="Re-seal on its own">
                    {[true, false].map((on) => (
                      <button key={String(on)} type="button" className="keys__k" disabled={working} aria-pressed={s.auto_reseal === on}
                        onClick={() => {
                          if (s.auto_reseal !== on) {
                            void run("auto", () => setAutoReseal(on), on ? "The copy will re-seal on its own" : "Stopped re-sealing on its own");
                          }
                        }}>
                        {on ? "On" : "Off"}
                      </button>
                    ))}
                  </span>
                } />
            )}
            {s.encrypted && (
              <Line name="Change the passphrase" sub="Copies sealed before still open with the old passphrase."
                control={<Do word="Change" busy={working} onClick={open("change")} />} />
            )}
            {sealed !== null && restored === null && next !== "restore" && (
              <Line name="Restore from the sealed copy" sub="Replaces this log. The current one is kept, not deleted."
                control={<Do word="Restore" busy={working} onClick={open("restore")} />} />
            )}
            {s.encrypted && sealed !== null && (
              <Line name="Delete the sealed copy" sub="Anything Google already uploaded is not affected."
                control={<Do word="Delete" danger busy={working} onClick={open("remove")} />} />
            )}
            {s.encrypted && (
              <Line name="Stop encrypting the log" sub="The encrypted file is kept, not deleted."
                control={<Do word="Stop" danger busy={working} onClick={open("disable")} />} />
            )}
            {/* Does not say what state that file is in. A restore supersedes
                whatever was live, which may have been an empty plain database,
                and turning encryption off supersedes an encrypted one. */}
            {s.superseded_path && restored === null && (
              <Line name="An earlier log is still here"
                sub={`Kept at ${s.superseded_path}. The next replacement removes it.`} />
            )}
          </div>
        </Panel>
      )}

      <Sheet open={doing.value === "enable"} onClose={doing.hide} title="Encrypt the log">
        {encryptForm}
      </Sheet>

      <Sheet open={doing.value === "change"} onClose={doing.hide} title="Change the passphrase">
        <form className="sheet__stack" onSubmit={(e) => { e.preventDefault(); if (!working) doChange(); }}>
          <p className="note">
            Nothing can reset the passphrase. Copies sealed before still open with the old one.
          </p>
          <div className="fields">
            <Secret label="Current passphrase" value={current} onChange={setCurrent} />
            <Secret label="New passphrase" fresh value={pass} onChange={setPass} />
            <Secret label="The new passphrase again" fresh value={confirm} onChange={setConfirm} />
          </div>
          {trouble}
          <button type="submit" className="key key--main" disabled={working}>
            {busy === "change" ? "Changing…" : "Change the passphrase"}
          </button>
        </form>
      </Sheet>

      <Sheet open={doing.value === "disable"} onClose={doing.hide} title="Stop encrypting the log">
        <form className="sheet__stack" onSubmit={(e) => { e.preventDefault(); if (!working) doDisable(); }}>
          <p className="note">
            Enter the current passphrase to rewrite the log without encryption. The encrypted file is
            kept, not deleted.
          </p>
          <div className="fields">
            <Secret label="Current passphrase" value={disablePass} onChange={setDisablePass} />
          </div>
          {trouble}
          <div className="acts">
            <button type="submit" className="key key--danger" disabled={working}>
              {busy === "disable" ? "Decrypting…" : "Stop encrypting"}
            </button>
            <button type="button" className="key" disabled={working} onClick={doing.hide}>Cancel</button>
          </div>
        </form>
      </Sheet>

      <Sheet open={doing.value === "remove"} onClose={doing.hide} title="Delete the sealed copy">
        <div className="sheet__stack">
          <p className="note">
            Delete the sealed copy from this phone? Anything Google already uploaded is not affected.
          </p>
          {trouble}
          <div className="acts">
            <button type="button" className="key key--danger" disabled={working}
              onClick={() => run("remove", removeSealedBackup, "Sealed copy deleted")}>
              {busy === "remove" ? "Deleting…" : "Delete the copy"}
            </button>
            <button type="button" className="key" disabled={working} onClick={doing.hide}>Cancel</button>
          </div>
        </div>
      </Sheet>

      <Sheet open={doing.value === "restore"} onClose={doing.hide} title="Restore from the sealed copy">
        <form className="sheet__stack" onSubmit={(e) => {
          e.preventDefault();
          if (working) return;
          if (sure) return void doRestore();
          if (!restorePass) return setError("Enter the recovery passphrase.");
          setError(null);
          setSure(true);
        }}>
          <p className="note">
            Replaces this log{s?.sealed_at ? ` with the copy sealed ${when(s.sealed_at)}` : ""}. The
            current one is kept, not deleted.
          </p>
          <div className="fields">
            <Secret label="Recovery passphrase" value={restorePass} onChange={setRestorePass} />
          </div>
          {trouble}
          {sure ? (
            <>
              <p className="alert" role="status">
                Replace the current log with the sealed copy? The current log will be kept aside.
              </p>
              <div className="acts">
                <button type="submit" className="key key--danger" disabled={working}>
                  {busy === "restore" ? "Restoring…" : "Replace the log"}
                </button>
                <button type="button" className="key" disabled={working} onClick={() => setSure(false)}>Cancel</button>
              </div>
            </>
          ) : (
            <button type="submit" className="key key--main" disabled={working}>
              Replace this log with the sealed copy
            </button>
          )}
        </form>
      </Sheet>
    </div>
  );
}

/** Brings a refusal into view, wherever on the page the key was pressed. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

/**
 * One of the places the log is. `to` is the line down to the next one: whole
 * when what is there matches, part when it is behind or cannot be known, and
 * none when nothing goes there.
 */
function Place(p: {
  has: boolean;
  to?: "whole" | "part" | "none";
  name: ReactNode;
  figure?: string;
  info: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className={`vault__at${p.has ? " is-here" : ""}${p.to ? ` is-${p.to}` : ""}`}>
      <div className="vault__head">
        <h2 className="vault__name">{p.name}</h2>
        {p.info}
        {p.figure && <span className="vault__fig fig">{p.figure}</span>}
      </div>
      <div className="vault__say">{p.children}</div>
    </li>
  );
}

/** A key at the end of a line, opening the sheet that asks before it does anything. */
function Do(p: { word: string; danger?: boolean; busy: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`key key--sm${p.danger ? " key--danger" : ""}`} aria-haspopup="dialog"
      disabled={p.busy} onClick={p.onClick}>
      {p.word}
    </button>
  );
}

function Secret(p: { label: string; fresh?: boolean; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={p.label} tall>
      <input className="field" type="password" autoComplete={p.fresh ? "new-password" : "current-password"}
        value={p.value} onChange={(e) => p.onChange(e.target.value)} />
    </Field>
  );
}
