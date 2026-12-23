import { useCallback, useEffect, useState } from "react";
import { getGoals } from "../api";
import type { GoalsView } from "../types";
import { BoardRow } from "../components/Board";
import ScreenHead from "../components/ScreenHead";
import { ownArtLine } from "../lib/exerciseArt";
import { isAndroid } from "../lib/desktop";

const ownArt = ownArtLine();

interface Props {
  onOpenProfile: () => void;
  onOpenSettings: () => void;
  onOpenImport: () => void;
  onOpenAllergies: () => void;
  /** The way out, beside the way in. Both live in this group because the log
   * belongs to the person, and a screen about who the figures are for is where
   * "and they are yours to take" belongs too. */
  onOpenExport: () => void;
  onOpenNudges: () => void;
  onOpenHousehold: () => void;
  onOpenBackup: () => void;
}

/**
 * The profile's home, and the one place it lives instead of a bare icon.
 *
 * An unlabelled avatar in the corner of the header used to be the only way in,
 * which told the user nothing about what it opened or why they would tap it.
 * This screen is a real destination: it states what a profile buys before
 * asking for one, the same "what this changes" framing Profile itself opens
 * with, so arriving here from the nav and arriving here mid-onboarding read
 * the same way.
 */
export default function You(p: Props) {
  const [view, setView] = useState<GoalsView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await getGoals());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const profile = view?.profile ?? null;
  const placed = view?.group_label ?? null;
  const inForce = view?.energy_target ?? null;

  const identity = placed
    ? placed
    : profile?.sex || profile?.birth_year
      ? "Profile started"
      : "No profile yet";

  const identitySub = [
    profile?.birth_year ? `Born ${profile.birth_year}` : null,
    profile?.height_cm ? `${profile.height_cm} cm` : null,
    profile?.weight_kg ? `${profile.weight_kg} kg` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="screen screen--list">
      <ScreenHead title="You" />

      {error && <p className="alert" role="alert">{error}</p>}

      {/* Who the figures are for, and what that buys: the two things the
          profile changes, each on its own row with its state as the figure. */}
      <div className="tiles">
        <BoardRow glyph="pencil" title={identity} sub={identitySub || "Age, body, life stage"} onClick={p.onOpenProfile} />
        <BoardRow glyph="tag" tone="ref" title="Nutrient targets"
          sub={placed ? `The DRIs for ${placed.toLowerCase()}` : "FDA Daily Values, one adult column"}
          figure={placed ? "yours" : "generic"} onClick={p.onOpenSettings} />
        <BoardRow glyph="tag" tone="ref" title="Energy target"
          sub={inForce === null ? "None set, so no progress bar" : inForce.basis === "user_set" ? "The figure you set" : "Estimated from your body"}
          figure={inForce === null ? "none" : Math.round(inForce.kcal).toLocaleString()}
          unit={inForce === null ? undefined : "kcal"} onClick={p.onOpenSettings} />
      </div>

      <div className="tiles">
        <BoardRow glyph="del" tone="ref" title="Allergies" sub="Flagged on packs, and reaction days" onClick={p.onOpenAllergies} />
        <BoardRow glyph="copy" tone="ref" title="Your devices" sub="The others in this kitchen" onClick={p.onOpenHousehold} />
        {isAndroid() && <BoardRow glyph="repeat" tone="ref" title="Nudges" sub="Reminders to log, at times you set" onClick={p.onOpenNudges} />}
      </div>

      <div className="tiles">
        <BoardRow glyph="move" tone="ref" title="Import a spreadsheet" sub="Bring in a log you kept elsewhere" onClick={p.onOpenImport} />
        <BoardRow glyph="move" tone="ref" title="Export your log" sub="A spreadsheet of what you logged, to keep" onClick={p.onOpenExport} />
        {isAndroid() && <BoardRow glyph="bag" tone="ref" title="Backup" sub="One sealed file, carried by Google" onClick={p.onOpenBackup} />}
      </div>

      <p className="t-cap" style={{ color: "var(--ink-3)", textAlign: "center", margin: "var(--s2) 0" }}>
        Everything stays on this device, in the same file as your food log, until you export it
        somewhere yourself.
      </p>

      {/* The credit the drawings' licence asks for, somewhere a person can find
          it without opening a lift. It is also printed under each close-up. */}
      <p className="t-cap" style={{ color: "var(--ink-3)", textAlign: "center", margin: "0 0 var(--s2)" }}>
        Exercise drawings by Greg Priday for Everkinetic (everkinetic.com), under CC BY-SA 3.0,
        creativecommons.org/licenses/by-sa/3.0, recoloured for this app. Their licence covers the
        drawings only.{ownArt && ` ${ownArt}`}
      </p>
    </div>
  );
}
