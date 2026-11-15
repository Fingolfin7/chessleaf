import { useState } from "react";
import type { Repair, RepairOption } from "./SourceSelection";

type Props = {
  repair: Repair;
  diagramNumber?: number;
  busy: boolean;
  onApply: (option: RepairOption) => void;
  onEdit: (option: RepairOption) => void;
};

/**
 * A correction to the diagram that would let the passage play. Nothing is
 * saved until the reader confirms it here or in the position editor.
 */
export function RepairSuggestion({
  repair,
  diagramNumber,
  busy,
  onApply,
  onEdit,
}: Props) {
  const [confirming, setConfirming] = useState<RepairOption | null>(null);
  const diagram = diagramNumber ? `diagram ${diagramNumber}` : "the diagram";
  return (
    <section className="repair-suggestion" aria-label="Diagram correction">
      <strong>This passage does not fit the diagram as it was read</strong>
      <p>
        {repair.verified} of {repair.total} moves play from the recognised
        position.{" "}
        {repair.status === "tie"
          ? "Each of these single corrections would fit equally well. Check the print to see which is right:"
          : "A misread square is the usual cause:"}
      </p>
      <ul>
        {repair.options.map((option, i) => (
          <li key={i}>
            <p>
              {option.message}{" "}
              <span>
                ({option.moves} of {repair.total} moves would then play.)
              </span>
            </p>
            {confirming === option ? (
              <div className="repair-confirm" role="group">
                <span>
                  Save this correction to {diagram}? The passage is then checked
                  again.
                </span>
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => {
                    setConfirming(null);
                    onApply(option);
                  }}
                >
                  Save correction
                </button>
                <button type="button" onClick={() => setConfirming(null)}>
                  Cancel
                </button>
              </div>
            ) : (
              <div className="repair-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirming(option)}
                >
                  Correct the diagram
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onEdit(option)}
                >
                  Check in the editor
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
