import type { Branch } from "./SourceSelection";

const STATUS: Record<Branch["status"], string> = {
  ok: "",
  suggested: "Suggested start",
  choose: "Choose a start",
  withheld: "Not used",
  check: "Check where it starts",
  chosen: "Start you chose",
  omitted: "Left out",
};

type Props = {
  branches: Branch[];
  busy: boolean;
  /** Ask the server to re-read with this start, "none" to leave it out, "auto" to undo. */
  onChoose: (branch: string, start: string) => void;
};

/**
 * Where each variation starts, with the other positions it could start from.
 * Only positions the server offered can be chosen.
 */
export function BranchReview({ branches, busy, onChoose }: Props) {
  const listed = branches.filter(
    (branch) => branch.status !== "ok" || branch.starts.length > 1,
  );
  if (!listed.length) return null;
  const attention = listed.filter((branch) => branch.status !== "ok"),
    others = listed.filter((branch) => branch.status === "ok");
  const row = (branch: Branch) => {
    const current = branch.starts.find((start) => start.current);
    return (
      <li key={branch.id} className={`branch-start is-${branch.status}`}>
        <div>
          <strong>{branch.label}</strong>
          {STATUS[branch.status] && <span>{STATUS[branch.status]}</span>}
        </div>
        {branch.message && <p>{branch.message}</p>}
        <div className="branch-start-actions">
          {branch.starts.length > 0 && (
            <select
              aria-label={`Start of variation ${branch.label}`}
              disabled={busy}
              value={
                branch.status === "omitted" ? "none" : (current?.key ?? "")
              }
              onChange={(event) => onChoose(branch.id, event.target.value)}
            >
              {!current && branch.status !== "omitted" && (
                <option value="" disabled>
                  Choose where it starts
                </option>
              )}
              {branch.starts.map((start) => (
                <option key={start.key} value={start.key}>
                  {start.label}
                  {start.agrees === true
                    ? " · move number fits"
                    : start.agrees === false
                      ? " · move number does not fit"
                      : ""}
                </option>
              ))}
              <option value="none">Leave it out</option>
            </select>
          )}
          {branch.status === "suggested" && current && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onChoose(branch.id, current.key)}
            >
              Keep this start
            </button>
          )}
          {(branch.status === "chosen" || branch.status === "omitted") && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onChoose(branch.id, "auto")}
            >
              Undo
            </button>
          )}
        </div>
      </li>
    );
  };
  return (
    <section className="branch-review" aria-label="Variation starts">
      {!!attention.length && (
        <>
          <strong>Variation starts to check</strong>
          <ul>{attention.map(row)}</ul>
        </>
      )}
      {!!others.length && (
        <details>
          <summary>Move another variation ({others.length})</summary>
          <ul>{others.map(row)}</ul>
        </details>
      )}
    </section>
  );
}
