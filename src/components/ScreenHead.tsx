import type { ReactNode } from "react";

/**
 * The head of a screen inside a place: the way back, its name, and at most one
 * action. It stands where the place names do, so going in and out of a screen
 * changes one line and nothing else moves.
 *
 * Pass no action while an empty state is showing: its own key is that action.
 */
export default function ScreenHead({ title, onBack, action }: {
  title: string;
  onBack?: () => void;
  action?: ReactNode;
}) {
  return (
    <header className="top">
      <div className="top__row">
        {onBack && (
          <button type="button" className="top__back" onClick={onBack} aria-label="Back">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden>
              <path d="M14.5 5l-7 7 7 7" />
            </svg>
          </button>
        )}
        <h1 className="top__title">{title}</h1>
        {action && <div className="top__act">{action}</div>}
      </div>
    </header>
  );
}
