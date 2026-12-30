import { useCallback, useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { getPantry, listContainers } from "../api";
import Info from "../components/Info";
import { Panel } from "../components/Label";
import ReadingSheet from "../components/ReadingSheet";
import type { SheetTarget } from "../components/ReadingSheet";
import ScreenHead from "../components/ScreenHead";
import { foodColour } from "../lib/foodColour";
import { useHashSheetValue } from "../lib/hashSheet";
import { amount, howRead, lastLine, pantryPeriod, waitingLine } from "../lib/pantry";
import type { Container, ContainerSummary, Pantry as PantryData, PantryFood } from "../types";
import { lastRead, levelsOf } from "./ContainerHistory";
import "./Pantry.css";

interface Props {
  onBack?: () => void;
  onOpen: (containerId: string) => void;
  onAdd: () => void;
}

/**
 * The jars and bottles salt, oil, ghee and ketchup live in, each drawn to what
 * is left in it, under what its food's containers have shown over 90 days.
 *
 * The reading sheet is held in the hash as `reading=<container id>` rather
 * than in state, so the Android back gesture closes the sheet instead of
 * leaving the pantry from under it.
 */
export default function Pantry(p: Props) {
  const [data, setData] = useState<PantryData | null>(null);
  const [containers, setContainers] = useState<Container[]>([]);
  const [error, setError] = useState<string | null>(null);
  const reading = useHashSheetValue("reading");

  const load = useCallback(async () => {
    try {
      const { from, to } = pantryPeriod();
      const [pantry, list] = await Promise.all([getPantry(from, to), listContainers()]);
      setData(pantry);
      setContainers(list);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // The hash carries only the container's id, so what the sheet shows of it is
  // found again in what was loaded. Nothing until the pantry is in.
  const target = reading.value !== null && data ? targetOf(data, containers, reading.value) : null;

  const empty = data !== null && data.foods.length === 0 && data.finished.length === 0;

  return (
    <div className="screen screen--wide">
      <ScreenHead
        title="Jars you weigh"
        onBack={p.onBack}
        action={data && !empty ? <button type="button" className="key key--sm" onClick={p.onAdd}>Add a container</button> : undefined}
      />

      {error && <p className="alert" role="alert">{error}</p>}

      {data === null && !error && (
        <div aria-busy="true" aria-label="Loading your jars">
          {[0, 1, 2].map((i) => <div className="skel" key={i} style={{ width: `${80 - i * 12}%` }} />)}
        </div>
      )}

      {empty && (
        <div className="empty">
          <h3>No containers yet</h3>
          <p>Add your salt or oil jar to learn how much you really use.</p>
          <button type="button" className="key key--main" onClick={p.onAdd}>Add a container</button>
        </div>
      )}

      {data && !empty && (
        <div className="wt__foods">
          {data.foods.map((f, i) => (
            <Food key={f.food.fdc_id ?? f.food.custom_food_id} f={f} containers={containers}
              onOpen={p.onOpen} onRead={reading.show}
              action={i === 0 && (
                <Info title="How a jar's level is drawn">
                  <p>
                    The whole length is what the jar holds, where you have said so. Otherwise it is the
                    most it has read since it was last filled.
                  </p>
                  <p>Each thin line is an earlier reading since then.</p>
                  <p>Stripes mean the container has not been weighed empty, so its own weight is in the reading.</p>
                </Info>
              )} />
          ))}

          {data.finished.length > 0 && (
            <Panel title="Finished">
              {data.finished.map((c) => (
                <div className="wt__jar" key={c.id}>
                  <button type="button" className="wt__open" onClick={() => p.onOpen(c.id)}>
                    <span className="wt__words">
                      <span className="line__name">{c.name}</span>
                      <span className="line__sub">{howRead(c.read_by)}</span>
                    </span>
                  </button>
                </div>
              ))}
            </Panel>
          )}
        </div>
      )}

      {/* Saving closes the sheet the way every other close does, a step back,
          then reads the pantry again so the line shows the reading just made. */}
      {target && (
        <ReadingSheet
          key={target.id}
          target={target}
          onClose={reading.hide}
          onSaved={() => { reading.hide(); load(); }}
        />
      )}
    </div>
  );
}

/**
 * What the reading sheet needs to know about one container, with the food it
 * sits under. Only a container still in use can be read, so the finished ones
 * are not looked through.
 */
function targetOf(data: PantryData, containers: readonly Container[], id: string): SheetTarget | null {
  for (const food of data.foods) {
    const c = food.containers.find((x) => x.id === id);
    if (c) {
      return {
        id: c.id, name: c.name, description: food.description, read_by: c.read_by, cup_ml: c.cup_ml,
        last: lastRead(containers.find((x) => x.id === id)?.events ?? []),
      };
    }
  }
  return null;
}

/**
 * One food: the kitchen's use of it a day over the period, what a written
 * amount comes to, then its containers. A food read by its marks says ml
 * first, with grams beside it when its weight per ml is known.
 */
function Food({ f, action, containers, onOpen, onRead }: {
  f: PantryFood;
  action: ReactNode;
  containers: readonly Container[];
  onOpen: (id: string) => void;
  onRead: (id: string) => void;
}) {
  const ml = f.containers.some((c) => c.read_by === "marks") ? f.usage.used_per_day_ml : null;
  const g = f.usage.used_per_day_g;
  const written = f.factor.stretches > 0 ? f.typical_written_g : null;
  return (
    <Panel
      title={f.description}
      figure={g !== null ? amount(ml ?? g) : undefined}
      unit={`${ml !== null ? "ml" : "g"} a day`}
      action={action}
      note={(g !== null || written !== null || f.waiting) && (
        <>
          {g !== null && `Used in the kitchen, last 90 days${ml !== null ? `, ${amount(g)}\u00a0g a day` : ""}. `}
          {written !== null && `Your ${amount(written)}\u00a0g comes to about ${amount(written * f.factor.factor)}\u00a0g. `}
          {f.waiting && waitingLine(f.waiting, f.containers[0]?.name ?? "container", f.description)}
        </>
      )}
    >
      <div style={{ "--food": foodColour(f.description) } as CSSProperties}>
        {f.containers.map((c) => (
          <Jar key={c.id} c={c} whole={containers.find((x) => x.id === c.id)}
            // Said once, by the food, where the food waits for the same thing.
            waiting={c.waiting !== null && c.waiting !== f.waiting ? waitingLine(c.waiting, c.name, f.description) : null}
            onOpen={() => onOpen(c.id)} onRead={() => onRead(c.id)} />
        ))}
      </div>
    </Panel>
  );
}

/** A container on its side, filled to what is left, with a notch where each reading since the last refill stood. */
function Jar({ c, whole, waiting, onOpen, onRead }: {
  c: ContainerSummary;
  whole: Container | undefined;
  waiting: string | null;
  onOpen: () => void;
  onRead: () => void;
}) {
  const last = lastLine(c.last);
  const levels = whole ? levelsOf(whole) : null;
  const steps = levels?.steps ?? [];
  const filled = steps.slice(Math.max(0, steps.map((s) => s.e.kind).lastIndexOf("poured_in")));
  const known = filled.flatMap((s) => (s.after === null ? [] : [s.after]));
  const now = filled[filled.length - 1]?.after ?? null;
  const holds = levels?.unit === "ml" ? whole?.capacity_ml ?? 0 : 0;
  const full = Math.max(holds, ...known);
  // A lone reading has nothing to be a part of: how full the jar is cannot be said yet.
  const drawn = now !== null && full > 0 && (holds > 0 || known.length > 1 || filled[filled.length - 1].e.kind === "poured_in");
  return (
    <div className="wt__jar">
      <button type="button" className="wt__open" onClick={onOpen}>
        <span className="wt__words">
          <span className="line__name">{c.name}</span>
          <span className="line__fig fig">{last ? last.value : "—"}</span>
          <span className="line__sub">
            {howRead(c.read_by)}{levels?.withJar ? ", container included" : ""}, {last ? last.when : "nothing yet"}
          </span>
          {waiting && <span className="line__sub wt__wait">{waiting}</span>}
        </span>
        {drawn ? (
          <span className="wt__level" aria-hidden>
            <i className={levels?.withJar ? "is-withjar" : undefined} style={{ width: `${(now / full) * 100}%` }} />
            {known.filter((v) => v > now && v < full).map((v, i) => <b key={i} style={{ left: `${(v / full) * 100}%` }} />)}
          </span>
        ) : (
          <span className="wt__unknown">{c.last?.kind === "reading" ? "One more reading shows how far it has gone down." : "Nothing to draw yet."}</span>
        )}
      </button>
      <button type="button" className="key key--sm wt__read" onClick={onRead}
        aria-label={`Record a reading of the ${c.name.toLowerCase()}`}>
        {c.read_by === "marks" ? "Read" : "Weigh"}
      </button>
    </div>
  );
}
