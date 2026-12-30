import { useEffect, useRef, useState } from "react";
import { deleteContainer, getContainer, saveContainer, searchFoods, suggestDensity } from "../api";
import FormChips from "../components/FormChips";
import { Field, Panel } from "../components/Label";
import ScreenHead from "../components/ScreenHead";
import { displayName, familyOf, ingredientOf, rawFirst } from "../lib/foodForms";
import type { ContainerUnit, Density, FoodFamily, FoodHit, FoodRef, ReadBy } from "../types";
import "./Pantry.css";

interface Props {
  /** The container being changed, or null to add one. */
  id: string | null;
  onDone: (id: string) => void;
  onCancel: () => void;
  /** After a delete: back to the pantry. */
  onDeleted: () => void;
}

/** The answers a save can turn back, by the id of the field that holds each. */
type At = "name" | "food" | "capacity" | "empty" | "cup" | "pour";

const POUR_UNITS: { id: ContainerUnit; label: string }[] = [
  { id: "g", label: "g" },
  { id: "kg", label: "kg" },
  { id: "ml", label: "ml" },
  { id: "l", label: "L" },
];

/**
 * Add a container, or change one, on one screen: what it is, what is in it,
 * how it is read, and the first pack poured in.
 *
 * The food's weight per ml is shown with where it came from — the pack, or
 * USDA's household measures — because an ml reading only counts in grams
 * through it. Weighing a cupful replaces either.
 */
export default function ContainerEditor(p: Props) {
  const [loading, setLoading] = useState(p.id !== null);
  const [name, setName] = useState("");
  const [food, setFood] = useState<FoodRef | null>(null);
  const [foodName, setFoodName] = useState("");
  /**
   * The forms of the food picked on this visit, from its hit, for the chips
   * under it. Null for a container opened as it was: the form in it was
   * chosen when it was made, and is not offered again.
   */
  const [pickedFamily, setPickedFamily] = useState<FoodFamily | null>(null);
  const [readBy, setReadBy] = useState<ReadBy>("scale");
  const [cupMl, setCupMl] = useState(240);
  const [capacity, setCapacity] = useState("");
  const [emptyG, setEmptyG] = useState("");
  const [density, setDensity] = useState<Density | null>(null);
  const [weighing, setWeighing] = useState(false);
  const [cupG, setCupG] = useState("");
  const [pour, setPour] = useState("");
  const [pourUnit, setPourUnit] = useState<ContainerUnit>("g");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<FoodHit[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadTick, setLoadTick] = useState(0);
  const [foodChanged, setFoodChanged] = useState(p.id === null);
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState<{ at: At; say: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const seq = useRef(0);

  // An existing container opens as it is.
  useEffect(() => {
    if (p.id === null) {
      setLoading(false);
      setLoadError(null);
      setFoodChanged(true);
      return;
    }
    let live = true;
    setLoading(true);
    setLoadError(null);
    setFoodChanged(false);
    getContainer(p.id)
      .then((c) => {
        if (!live) return;
        setName(c.name);
        setFood(c.food);
        setFoodName(c.description);
        setReadBy(c.read_by);
        setCupMl(c.cup_ml);
        setCapacity(c.capacity_ml === null ? "" : String(c.capacity_ml));
        setEmptyG(c.empty_g === null ? "" : String(c.empty_g));
        setDensity(c.density);
        if (c.density?.source === "weighed") {
          setWeighing(true);
          setCupG(String(Math.round(c.density.g_per_ml * c.cup_ml)));
        } else {
          setWeighing(false);
          setCupG("");
        }
        setLoading(false);
      })
      .catch((e) => { if (live) { setLoadError(String(e)); setLoading(false); } });
    return () => { live = false; };
  }, [p.id, loadTick]);

  // Your own foods come first, as in every other place a food is picked.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setHits([]); return; }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      searchFoods(q, 8)
        // A food with a form as bought comes before one only ever cooked.
        .then((r) => { if (mine === seq.current) setHits(rawFirst(r)); })
        .catch((e) => setError(String(e)));
    }, 160);
    return () => clearTimeout(t);
  }, [query]);

  // A new food brings its own weight per ml, unless one was weighed.
  useEffect(() => {
    if (!food || !foodChanged) return;
    let live = true;
    suggestDensity(food)
      .then((d) => { if (live) setDensity(d); })
      .catch(() => { if (live) setDensity(null); });
    return () => { live = false; };
  }, [food, foodChanged]);

  // A pack poured into a container read by its marks is usually labelled by
  // volume, and one on the scale by weight; nothing typed is overruled.
  function chooseReadBy(r: ReadBy) {
    setReadBy(r);
    if (pour.trim() === "") setPourUnit(r === "marks" ? "ml" : "g");
  }

  function pick(h: FoodHit) {
    // What goes in a jar or a bottle goes in as it was bought: the uncooked
    // form of a food that comes in several, unless the words typed named
    // another, kept by its full description. Its other forms stay a tap away.
    const { fdcId, ownId, description } = ingredientOf(h, query);
    if (fdcId === null && ownId === null) return;
    setFood({ fdc_id: fdcId, custom_food_id: ownId });
    setFoodName(description);
    setPickedFamily(familyOf(h));
    setFoodChanged(true);
    setQuery("");
    setHits([]);
  }

  const pourInMl = pourUnit === "ml" || pourUnit === "l";
  const needsDensity = readBy === "marks" || (p.id === null && pour.trim() !== "" && pourInMl);
  const weighedCup = Number(cupG);
  const weighedOk = weighing && cupG.trim() !== "" && Number.isFinite(weighedCup) && weighedCup > 0;

  // The key is at the foot of the screen, so what is wrong may be out of sight above it.
  function refuse(at: At, say: string) {
    setWrong({ at, say });
    document.getElementById(`jar-${at}`)?.focus();
  }

  async function save() {
    setError(null);
    setWrong(null);
    if (!name.trim()) return refuse("name", "Give it a name, like Salt jar.");
    if (!food) return refuse("food", "Pick what's in it.");
    const num = (s: string) => (s.trim() === "" ? null : Number(s));
    const cap = readBy === "marks" ? num(capacity) : null;
    const empty = num(emptyG);
    const poured = p.id === null ? num(pour) : null;
    for (const [v, what, at] of [
      [cap, "What it holds", "capacity"], [empty, "The empty weight", "empty"], [poured, "The amount poured in", "pour"],
    ] as const) {
      if (v !== null && !(Number.isFinite(v) && v > 0)) return refuse(at, `${what} must be a number above zero.`);
    }
    if (weighing && !weighedOk) return refuse("cup", "Type what a full cup weighs, or turn weighing off.");
    setSaving(true);
    try {
      const id = await saveContainer(
        {
          name: name.trim(),
          food,
          description: foodName,
          read_by: readBy,
          empty_g: empty,
          capacity_ml: cap,
          cup_ml: cupMl,
        },
        { weighedCupG: weighedOk ? weighedCup : null, pouredIn: poured, pouredUnit: poured !== null ? pourUnit : null },
        p.id,
      );
      // Still "Saving…" after it has saved: the screen closes by going back a
      // step, which lands a moment later, and a Save live again in that moment
      // could write the same thing twice.
      p.onDone(id);
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  async function remove() {
    if (!p.id) return;
    try {
      await deleteContainer(p.id);
      p.onDeleted();
    } catch (e) {
      setError(String(e));
    }
  }

  if (loading) {
    return (
      <div className="screen">
        <ScreenHead title="Container" onBack={p.onCancel} />
        <div className="skel" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="screen">
        <ScreenHead title="Container" onBack={p.onCancel} />
        <p className="alert" role="alert">{loadError}</p>
        <div className="key-row">
          <button type="button" className="key" onClick={() => setLoadTick((t) => t + 1)}>Retry</button>
          <button type="button" className="key" onClick={p.onCancel}>Back</button>
        </div>
      </div>
    );
  }

  const saidOf = (at: At) => (wrong?.at === at ? wrong.say : null);

  return (
    <div className="screen wt__form">
      <ScreenHead title={p.id ? "Edit container" : "New container"} onBack={p.onCancel} />

      <Panel title="The container">
        <div className="fields">
          <Field label="Name" error={saidOf("name")}>
            <input id="jar-name" className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Salt jar"
              aria-invalid={wrong?.at === "name"} />
          </Field>

          <Field label="What's in it" tall group error={saidOf("food")}>
            {food ? (
              <span className="wt__within">
                <span className="wt__food">
                  <b>{foodName}</b>
                  <button
                    type="button"
                    className="key key--sm"
                    onClick={() => {
                      setFood(null);
                      setFoodName("");
                      setPickedFamily(null);
                      setDensity(null);
                      setWeighing(false);
                      setCupG("");
                      setFoodChanged(true);
                    }}
                  >
                    Change
                  </button>
                </span>
                {pickedFamily !== null && food.fdc_id !== null && (
                  <FormChips fdcId={food.fdc_id} known={pickedFamily}
                    onForm={(f) => {
                      setFood({ fdc_id: f.fdc_id, custom_food_id: null });
                      setFoodName(f.description);
                      setFoodChanged(true);
                    }} />
                )}
              </span>
            ) : (
              <span className="wt__within">
                <input id="jar-food" className="field" value={query} onChange={(e) => setQuery(e.target.value)} data-results-below
                  placeholder="Salt, sunflower oil, ghee…" aria-label="Search for what's in it" aria-invalid={wrong?.at === "food"} />
                {hits.length > 0 && (
                  <ul className="wt__hits">
                    {hits.map((h) => (
                      <li key={h.custom_food_id ?? h.fdc_id ?? h.description}>
                        <button type="button" className="line" onClick={() => pick(h)}>
                          <span className="line__name">{displayName(h)}</span>
                          {h.custom_food_id !== null && <span className="line__sub">yours</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </span>
            )}
          </Field>
        </div>
      </Panel>

      <Panel title="How you read it">
        <div className="keys wt__how" role="group" aria-label="How you read it">
          <button type="button" className="keys__k" aria-pressed={readBy === "scale"} onClick={() => chooseReadBy("scale")}>On the scale</button>
          <button type="button" className="keys__k" aria-pressed={readBy === "marks"} onClick={() => chooseReadBy("marks")}>By its marks</button>
        </div>
        <div className="fields">
          {readBy === "marks" ? (
            <>
              <Field label="A cup is" group>
                <span className="keys wt__cups">
                  {[240, 250].map((ml) => (
                    <button type="button" key={ml} className="keys__k" aria-pressed={cupMl === ml} onClick={() => setCupMl(ml)}>{ml} ml</button>
                  ))}
                </span>
              </Field>
              <Field label="Holds when full" hint="optional" unit="ml" error={saidOf("capacity")}>
                <input id="jar-capacity" className="field tnum" inputMode="decimal" value={capacity}
                  onChange={(e) => setCapacity(e.target.value)} aria-invalid={wrong?.at === "capacity"} />
              </Field>
            </>
          ) : (
            <Field label="Weighed empty" hint="optional" unit="g" error={saidOf("empty")}>
              <input id="jar-empty" className="field tnum" inputMode="decimal" value={emptyG}
                onChange={(e) => setEmptyG(e.target.value)} placeholder="when you can" aria-invalid={wrong?.at === "empty"} />
            </Field>
          )}

          {food && (needsDensity || weighing) && (
            weighing ? (
              <>
                <Field label={`A full ${cupMl} ml cup weighs`} unit="g" error={saidOf("cup")}
                  hint={weighedOk ? `${(weighedCup / cupMl).toFixed(2)} g per ml` : undefined}>
                  <input id="jar-cup" className="field tnum" inputMode="decimal" value={cupG}
                    onChange={(e) => setCupG(e.target.value)} autoFocus aria-invalid={wrong?.at === "cup"} />
                </Field>
                {density && density.source !== "weighed" && (
                  <button type="button" className="key key--sm wt__instead" onClick={() => { setWeighing(false); setCupG(""); }}>
                    Use {density.note.split(":")[0] === "USDA" ? "USDA's figure" : "the pack's figure"} instead
                  </button>
                )}
              </>
            ) : (
              <>
                <div className="frow">
                  <span className="frow__k">
                    Weight per ml
                    <small>{density ? density.note : `Not known for ${foodName.toLowerCase()} yet`}</small>
                  </span>
                  <span className="frow__v">
                    <span className="fig wt__perml">{density ? density.g_per_ml.toFixed(2) : "—"}</span>
                    {density && <span className="frow__u">g per ml</span>}
                  </span>
                </div>
                <button type="button" className="key key--sm wt__instead" onClick={() => setWeighing(true)}>
                  {density ? "Weigh a cupful instead" : "Weigh a cupful"}
                </button>
              </>
            )
          )}
        </div>
      </Panel>

      {p.id === null && (
        <Panel title="The first pack">
          <div className="fields">
            <Field label="Poured in now" hint="optional" error={saidOf("pour")}>
              <input id="jar-pour" className="field tnum" inputMode="decimal" value={pour}
                onChange={(e) => setPour(e.target.value)} placeholder="from the label" aria-invalid={wrong?.at === "pour"} />
            </Field>
          </div>
          <div className="keys wt__packs" role="group" aria-label="Unit of the pack">
            {POUR_UNITS.map((u) => (
              <button key={u.id} type="button" className="keys__k" aria-pressed={pourUnit === u.id} onClick={() => setPourUnit(u.id)}>{u.label}</button>
            ))}
          </div>
        </Panel>
      )}

      {p.id && (
        confirmDelete ? (
          <div className="wt__end">
            <p className="note">Delete {name}? Its readings stop counting. Meals already logged keep their amounts.</p>
            <div className="key-row">
              <button type="button" className="key key--danger" onClick={remove}>Delete</button>
              <button type="button" className="key" onClick={() => setConfirmDelete(false)}>Keep</button>
            </div>
          </div>
        ) : (
          <div className="key-row">
            <button type="button" className="key key--danger" onClick={() => setConfirmDelete(true)}>Delete container</button>
          </div>
        )
      )}

      {error && <p className="alert" role="alert">{error}</p>}

      <div className="foot">
        <button type="button" className="key key--main" onClick={save} disabled={saving}>
          {saving ? "Saving…" : p.id ? "Save container" : "Add to pantry"}
        </button>
      </div>
    </div>
  );
}
