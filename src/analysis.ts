import type { PathMove } from "./Board";
import type { LineMove } from "./SourceSelection";

/** The reader's own moves on one diagram, as a tree with variations. */
export type AnalysisNode = {
  id: string;
  parent: string | null;
  uci: string;
  san: string;
  fen: string;
};
export type AnalysisTree = {
  rootFen: string;
  nodes: AnalysisNode[];
  current: string | null;
};
export type SavedAnalysis = Record<
  string,
  Partial<Record<"w" | "b", AnalysisTree>>
>;

/** Positions match when pieces, side to move, castling and en passant do. */
export const samePosition = (a: string, b: string) =>
  a.split(" ").slice(0, 4).join(" ") === b.split(" ").slice(0, 4).join(" ");

export function nodeAtPath(
  tree: AnalysisTree,
  startFen: string,
  moves: string[],
) {
  if (!samePosition(tree.rootFen, startFen)) return undefined;
  let node: AnalysisNode | undefined;
  for (const uci of moves) {
    const parent = node?.id ?? null;
    node = tree.nodes.find(
      (item) => item.parent === parent && item.uci === uci,
    );
    if (!node) return undefined;
  }
  return node;
}

let counter = 0;
const newId = () => `m${Date.now().toString(36)}${(counter++).toString(36)}`;

/** Follow a played line from the root, adding any moves not yet in the tree. */
export function addPath(tree: AnalysisTree, path: PathMove[]): AnalysisTree {
  const nodes = [...tree.nodes];
  let parent: string | null = null;
  for (const move of path) {
    let node = nodes.find(
      (item) => item.parent === parent && item.uci === move.uci,
    );
    if (!node) {
      node = { id: newId(), parent, ...move };
      nodes.push(node);
    }
    parent = node.id;
  }
  return { ...tree, nodes, current: parent };
}

/** Remove a move together with everything played after it. */
export function removeBranch(tree: AnalysisTree, id: string): AnalysisTree {
  const doomed = new Set([id]);
  const children = new Map<string, string[]>();
  for (const node of tree.nodes) {
    if (node.parent) {
      const list = children.get(node.parent) ?? [];
      list.push(node.id);
      children.set(node.parent, list);
    }
  }
  for (const parent of doomed)
    for (const child of children.get(parent) ?? []) doomed.add(child);
  return {
    ...tree,
    nodes: tree.nodes.filter((node) => !doomed.has(node.id)),
    current: tree.current && doomed.has(tree.current) ? null : tree.current,
  };
}

/** Moves from the root to a node, in playing order. */
export function pathTo(tree: AnalysisTree, id: string | null): AnalysisNode[] {
  const byId = new Map(tree.nodes.map((node) => [node.id, node]));
  const path: AnalysisNode[] = [];
  for (let node = id ? byId.get(id) : undefined; node; ) {
    path.unshift(node);
    node = node.parent ? byId.get(node.parent) : undefined;
  }
  return path;
}

export type AnalysisMove = LineMove & { id: string };

/** The first move tried at each point is the main line; later tries branch. */
export function asLine(tree: AnalysisTree): AnalysisMove[] {
  const children = new Map<string | null, AnalysisNode[]>();
  for (const node of tree.nodes)
    children.set(node.parent, [...(children.get(node.parent) ?? []), node]);
  const fenBefore = (parent: string | null) =>
    parent ? tree.nodes.find((node) => node.id === parent)!.fen : tree.rootFen;
  const move = (node: AnalysisNode): AnalysisMove => ({
    id: node.id,
    token: node.san,
    san: node.san,
    uci: node.uci,
    fen: node.fen,
    variations: [],
  });
  function line(parent: string | null): AnalysisMove[] {
    const [main, ...others] = children.get(parent) ?? [];
    if (!main) return [];
    return [
      {
        ...move(main),
        variations: others.map((other) => ({
          startFen: fenBefore(parent),
          moves: [move(other), ...line(other.id)],
        })),
      },
      ...line(main.id),
    ];
  }
  return line(null);
}
