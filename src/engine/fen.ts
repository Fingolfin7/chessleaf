/** FEN from a diagram's 64 labels in image order (row 0 at the top). */

export function labelsToFen(labels: string[], turn = "w"): string {
  const rows: string[] = [];
  for (let r = 0; r < 8; r++) {
    let result = "";
    let empty = 0;
    for (let c = 0; c < 8; c++) {
      const label = labels[r * 8 + c];
      if (label === "1") empty++;
      else {
        if (empty) result += String(empty);
        empty = 0;
        result += label;
      }
    }
    if (empty) result += String(empty);
    rows.push(result);
  }
  return `${rows.join("/")} ${turn} - - 0 1`;
}

/** FEN for image-ordered labels; a Black-side diagram is read rotated. */
export function positionFen(labels: string[], orientation = "white", turn = "w"): string {
  return labelsToFen(orientation === "black" ? [...labels].reverse() : labels, turn);
}

