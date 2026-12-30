import { useEffect, useRef, useState } from "react";
import { copyEntries, deleteLogEntry, getEntrySnapshot, restoreLogEntry, setEntryTags, todayIso } from "../api";
import type { DayView, EntryBreakdown, EntryPartView, LogEntry, Origin } from "../types";
import { describeVolume } from "../types";
import { partsTotal, rowFigure } from "../lib/energy";
import {
  densityNote, gapText, portionText, potNote, provenanceText, quantityText, tagText, vesselText, waterNote,
} from "../lib/entryText";
import { foodColour, foodColours } from "../lib/foodColour";
import { displayName } from "../lib/foodForms";
import { stateOf } from "../lib/nutrient";
import CorrectEntry from "./CorrectEntry";
import Info from "./Info";
import { Line, Panel } from "./Label";
import Sheet from "./Sheet";
import TagPicker from "./TagPicker";
import Tape from "./Tape";
import { useAnnounce } from "./UndoBar";
import "./Entry.css";

/**
 * One logged entry: what it came to and how much of it there was, what went
 * into it, how much of the day it was, and what can be done with it.
 *
 * Anything uncertain about a figure ("≥", "95% measured", "pot not weighed",
 * corrected, filled in later) is said under that figure and stays there while
 * the entry is being corrected. The method is behind the (i) beside it.
 *
 * Open on an entry id in the hash (`entry=<id>`), so Back closes it, and an
 * (i) opened inside it closes back down to it.
 */
export default function EntrySheet(p: {
  day: DayView | null;
  /** The entry the hash names, or null. */
  id: string | null;
  onClose: () => void;
  /** The day changed: re-read it. */
  onChanged: () => void;
  /** Ask where this entry should go instead: another day, another sitting. */
  onMove: () => void;
}) {
  const entry = p.id === null ? undefined : p.day?.entries.find((e) => e.id === p.id);
  const breakdown = entry ? p.day?.breakdowns.find((b) => b.entry_id === entry.id) : undefined;
  return (
    <Sheet open={entry !== undefined} onClose={p.onClose} title={entry ? displayName(entry) : ""}>
      {/* Keyed, so a sheet moved to another entry starts with nothing of the
          last one's: a half-chosen tag, an open correction, an error. */}
      {entry && p.day && (
        <Body key={entry.id} day={p.day} e={entry} b={breakdown}
          onClose={p.onClose} onChanged={p.onChanged} onMove={p.onMove} />
      )}
    </Sheet>
  );
}

function Body({ day, e, b, onClose, onChanged, onMove }: {
  day: DayView;
  e: LogEntry;
  b: EntryBreakdown | undefined;
  onClose: () => void;
  onChanged: () => void;
  onMove: () => void;
}) {
  const announce = useAnnounce();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tagging, setTagging] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  /**
   * The tags as last chosen here, ahead of the day's reload.
   *
   * Without this, each change reads the other dimension off the entry as the
   * server last returned it, so setting an origin and then a cuisine before
   * the refetch lands would write the new cuisine beside the OLD origin and
   * silently drop the first answer.
   */
  const [tags, setTags] = useState<{ origin: Origin | null; cuisine: string | null }>({
    origin: e.origin, cuisine: e.cuisine,
  });
  /* The latest, for an Undo pressed after this sheet, and perhaps Today, has
     gone: the bar outlives both. */
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;

  /* What the entry is says where it came from, where it can: an entry logged
     before that was worked out reads the same as one logged after. */
  const shown = { ...tags, origin: e.implied_origin ?? tags.origin };
  const isSupplement = e.source_kind === "supplement";
  const isWater = e.source_kind === "water";
  const isCustom = e.source_kind === "custom";
  const parts = b?.components ?? [];
  const gap = gapText(e, b);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await deleteLogEntry(e.id);
    } catch (err) {
      // The sheet stays up with the reason in it: nothing was removed.
      setError(String(err));
      setBusy(false);
      return;
    }
    onClose();
    onChanged();
    const id = e.id;
    announce({
      message: `Removed ${displayName(e)}`,
      // The same entry back, with its id, its place in the day, and the values
      // frozen when it was first logged; never a second log of the food,
      // which would value it against whatever the food says today.
      undo: async () => {
        await restoreLogEntry(id);
        changedRef.current();
      },
    });
  }

  /** The same thing again today, in the sitting it was had at: a new entry, valued as the food stands now. */
  async function again() {
    setBusy(true);
    setError(null);
    try {
      const r = await copyEntries([e.id], todayIso());
      if (r.ids.length === 0) {
        setError(`${displayName(e)} is no longer there to log`);
        setBusy(false);
        return;
      }
      onClose();
      onChanged();
      announce({
        message: `${displayName(e)} added to ${e.meal} today`,
        undo: async () => {
          for (const id of r.ids) await deleteLogEntry(id);
          changedRef.current();
        },
      });
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  }

  const quantity = quantityText(e);
  const [, count, unit] = quantity.match(/^([\d.,]+)\s*(.*)$/) ?? [];
  const about = [
    // What the portion was a portion of; the amount itself is the figure above.
    portionText(e, b, true).slice(quantity.length).trim(),
    potNote(e, b, true),
    waterNote(e),
    densityNote(e),
    vesselText(e) && `weighed in ${vesselText(e)}`,
  ].filter(Boolean).join(", ");
  // Logged as it is, an entry's history is method and sits in the (i). A
  // correction, or values worked out after the fact, is a state of THESE
  // figures, so it is said beside them.
  const history = b && b.basis !== "logged" ? provenanceText(b) : null;
  // Water's energy is nought and says nothing; a tablet that states none has
  // none to show.
  const energy = isWater ? null : b?.energy ?? null;
  const state = energy && energyState(energy);
  const colours = foodColours(parts.map(displayName));

  return (
    <div className="sheet__stack">
      {!correcting && (
        <div className="entry-hero">
          {energy && (
            <div className="entry-hero__cell entry-hero__cell--lead">
              <p className="entry-hero__name">
                Energy
                <Info title="How an entry's energy is counted">
                  <p>
                    An entry keeps the values it was frozen with — when it was logged, unless this sheet
                    says it was corrected or filled in later — so changing the food or the recipe since
                    has not moved them. Correcting the entry is the way to change them on purpose.
                  </p>
                  <p>
                    Where at least four-fifths of it by weight has an energy figure, it reads as a figure,
                    with how much was measured beside it. Where less does, it reads “≥”, at least this
                    much, and where none of it does, “—”. Neither is counted as zero. The day's figure is
                    these added up, entry by entry, by the same rule.
                  </p>
                </Info>
              </p>
              {rowFigure(energy) === "—"
                ? <p className="entry-hero__fig is-unknown fig">—</p>
                : <p className="entry-hero__fig fig">{rowFigure(energy)}<small>kcal</small></p>}
              {state && <p className="entry-hero__say">{state}</p>}
            </div>
          )}
          <div className={energy ? "entry-hero__cell" : "entry-hero__cell entry-hero__cell--lead"}>
            <p className="entry-hero__name">Amount</p>
            {count === undefined
              ? <p className="entry-hero__words">{quantity}</p>
              : <p className="entry-hero__fig fig">{count}<small>{unit}</small></p>}
            {about && <p className="entry-hero__say">{about}</p>}
          </div>
        </div>
      )}

      {history && <p className="note">{history}</p>}

      {correcting ? (
        <CorrectEntry entryId={e.id} onChanged={onChanged} onBack={() => setCorrecting(false)}
          showProvenance={history === null} about={about} hasEnergy={energy !== null} sure={state} />
      ) : (
        <>
          {isSupplement && parts.length > 0 && (
            <Panel title="What the panel says" action={(
              <Info title="How a supplement is counted">
                <p>
                  Counted per dose rather than by weight, so it adds to the day's nutrients without
                  changing how well your food is measured.
                </p>
              </Info>
            )}>
              {parts.map((c, i) => <p className="note" key={i}>{displayName(c)}</p>)}
            </Panel>
          )}

          {isCustom && parts.length > 0 && (
            <Panel title="Where its values come from" action={gap && (
              <Info title="Why this food reads as unmeasured">
                <p>
                  Nothing is measured for this food, so it counts towards the day as unmeasured
                  rather than as zero — which is why some of the day's nutrients read “—”.
                </p>
              </Info>
            )}>
              {parts.map((c, i) => <p className="note" key={i}>{displayName(c)}</p>)}
            </Panel>
          )}

          {!isCustom && !isSupplement && parts.length > 0 && (
            <Panel title="What went into it" note="By raw weight" action={gap && (
              <Info title="What “no data” means here">
                <p>
                  An ingredient marked “no data” has no composition figures in the reference data.
                  Whatever it contributes is counted as unmeasured for the day, not as zero — which
                  is why some of the day's nutrients read “—” or “≥”.
                </p>
              </Info>
            )}>
              {/* What nothing is known about keeps its length on the tape, hatched instead of coloured. */}
              <svg className="vh" aria-hidden>
                <pattern id="entry-gap" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <path d="M0 0V5" stroke="var(--ink-3)" strokeWidth="2.5" />
                </pattern>
              </svg>
              <div className="entry-tape">
                <Tape items={parts.map((c, i) => ({
                  id: String(i), value: c.grams, colour: c.has_data ? colours[i] : "url(#entry-gap)",
                }))}>
                  {parts.map((c, i) => (
                    <div className={c.has_data ? "line" : "line is-old"} data-tape={i} key={i}>
                      <span>
                        <span className="line__name">{displayName(c)}</span>
                        {!c.has_data && <span className="line__sub">no data</span>}
                      </span>
                      <span className="line__fig fig">
                        {c.grams === null ? "—" : <>{c.grams.toFixed(c.grams < 10 ? 1 : 0)} <small>g</small></>}
                      </span>
                    </div>
                  ))}
                </Tape>
              </div>
            </Panel>
          )}

          {isWater ? <WaterShare day={day} e={e} /> : !isSupplement && <DayShare day={day} e={e} b={b} />}

          {/* Neither a supplement nor a bottle is a dish, and neither has a cuisine.
              A snack is not asked either, unless something was recorded for it,
              and a pack with a barcode has nothing left to ask. */}
          {!isSupplement && !isWater && e.implied_origin !== "packaged"
            && (e.meal !== "snack" || shown.origin || shown.cuisine) && (
            <div>
              <div className="lines entry-from">
                <Line name={tagText(shown, ", ", false) || "Where it came from is not recorded"} old={!tagText(shown)}
                  control={(
                    <button type="button" className="key key--sm" onClick={() => setTagging((t) => !t)} aria-expanded={tagging}
                      aria-label={tagging ? undefined : `${tagText(shown) ? "Change" : "Add"} where it came from`}>
                      {tagging ? "Done" : tagText(shown) ? "Change" : "Add"}
                    </button>
                  )} />
              </div>
              {tagging && (
                <TagPicker
                  origin={tags.origin}
                  cuisine={tags.cuisine}
                  origins={e.implied_origin ? [] : undefined}
                  onChange={async (origin, cuisine) => {
                    // Held here first so the next change in this sheet builds on
                    // this one rather than on whatever the last refetch returned.
                    setTags({ origin, cuisine });
                    try {
                      await setEntryTags(e.id, origin, cuisine);
                      onChanged();
                    } catch (err) {
                      setError(String(err));
                    }
                  }}
                />
              )}
            </div>
          )}

          {(displayName(e) !== e.description || (!isWater && b?.basis === "corrected")) && (
            <div className="entry-notes">
              {displayName(e) !== e.description && <p className="panel__note">Logged as “{e.description}”</p>}
              {!isWater && b?.basis === "corrected" && (
                <p className="panel__note">
                  Logging again uses current values. One-time ingredient and nutrient changes won’t carry over.
                </p>
              )}
            </div>
          )}

          <div className="entry-foot">
            {error && <p className="alert" role="alert">{error}</p>}
            {/* Water belongs to no sitting and is logged by the bottle, from its own row. */}
            {!isWater && (
              <button type="button" className="key key--main key--wide" onClick={again} disabled={busy}>
                {e.logged_on === todayIso() ? "Log again" : "Log again today"}
              </button>
            )}
            <div className="entry-foot__row">
              {!isWater && <button type="button" className="key" onClick={onMove}>Move</button>}
              <button type="button" className="key" onClick={() => { setError(null); setCorrecting(true); }}>Correct</button>
              <button type="button" className="key key--danger" onClick={remove} disabled={busy}>Remove</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

const HELD = [[1003, "Protein"], [1005, "Carbs"], [1004, "Fat"], [1079, "Fibre"]] as const;

/** What the entry held of each, as a length of what the whole day holds of it. */
function DayShare({ day, e, b }: { day: DayView; e: LogEntry; b: EntryBreakdown | undefined }) {
  const [parts, setParts] = useState<EntryPartView[] | null>(null);
  const [failed, setFailed] = useState(false);
  // `b` is read with the day, so a correction reads the record again too.
  useEffect(() => {
    let live = true;
    getEntrySnapshot(e.id).then(
      (s) => { if (live) { setParts(s.parts); setFailed(false); } },
      () => { if (live) setFailed(true); },
    );
    return () => { live = false; };
  }, [e.id, b]);
  // Four dashes would only repeat that nothing is known about it.
  if (failed || (parts && HELD.every(([id]) => { const t = partsTotal(parts, id); return t === null || rowFigure(t) === "—"; }))) return null;
  return (
    <Panel title="Its part of the day" note="Each bar is what was measured that day, and the coloured length is this.">
      <div className="entry-share">
        {HELD.map(([id, name]) => {
          const t = parts && partsTotal(parts, id);
          const whole = day.totals.find((x) => x.id === id)?.total.lower ?? 0;
          const known = t !== null && stateOf(t) !== "unknown" && whole > 0;
          return (
            <div className="entry-share__row" key={id}>
              <span>{name}</span>
              {/* No bar for what is unknown: an empty one would read as none. */}
              {known ? (
                <span className="entry-share__bar" aria-hidden>
                  <i style={{ width: `${Math.min(100, (t.lower / whole) * 100)}%`, background: foodColour(displayName(e)) }} />
                </span>
              ) : <span />}
              <span className="entry-share__fig fig">
                {parts === null ? "" : t === null || rowFigure(t) === "—" ? "—" : <>{rowFigure(t)} <small>g</small></>}
              </span>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

function WaterShare({ day, e }: { day: DayView; e: LogEntry }) {
  const whole = day.entries.reduce((n, x) => n + (x.water?.ml ?? 0), 0);
  if (!e.water || whole <= 0) return null;
  const [n, unit] = describeVolume(whole).split(" ");
  const total = unit === "ml" ? Number(n).toLocaleString() : n;
  return (
    <Panel title="Its part of the day's water" figure={total} unit={unit}>
      <div className="entry-share__bar entry-share__bar--water" aria-hidden>
        <i style={{ width: `${(e.water.ml / whole) * 100}%` }} />
      </div>
    </Panel>
  );
}

/**
 * The marker with an entry's energy, when it is not simply a figure.
 *
 * Including when it is a figure with a gap under it: up to a fifth of an
 * entry by weight can lack an energy figure and it still reads as one, by the
 * rule every total in the app follows. Twelve grams of ghee with no data in a
 * bowl of dal is that case, and ghee is the densest thing in the bowl, so
 * the share that was measured is said, the way the day's sheet says it.
 */
function energyState(t: NonNullable<EntryBreakdown["energy"]>): string | null {
  const s = stateOf(t);
  if (s === "unknown" || rowFigure(t) === "—") return "no energy figure in it";
  if (s === "partial") return "part of it has no energy figure";
  const share = t.coverage === null ? 100 : Math.round(t.coverage * 100);
  return share < 100 ? `${share}% measured` : null;
}
