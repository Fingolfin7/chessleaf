import { DEFAULT_POSITION } from "chess.js";
import type { ProposedMove } from "../../src/local/passages/lineTree";

export const START = DEFAULT_POSITION.replace("KQkq", "-");
export const KP = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
export const NUMBERED = "1 e4 Kd7 2 Kd2 Kd6 (1...Ke7 2 Ke2) 3 Kd3";
export const PLAIN = NUMBERED.replace("(1...Ke7 2 Ke2)", "(Ke7 Ke2)");
export const MISREAD = "4k3/8/8/8/8/8/8/3qK3 w - - 0 1";
export const CORRECTED = "4k3/8/8/8/8/8/8/3QK3 w - - 0 1";
export const CHECKS = "1 Qh5+ Kd8 2 Qh8+ Kc7";
export const IMAGE = "data:image/png;base64,AA==";

export const node = (id: string, parentId: string | null, move: string, isMainline = true, quote = move): ProposedMove =>
  ({ id, parentId, move, quote, isMainline });

export function proposal(nodes: ProposedMove[], transcript = nodes.map(({ quote }) => quote).join(" ")) {
  return { transcript, nodes, unresolved: [] };
}

const main = [node("a", null, "e4"), node("b", "a", "Kd7"), node("c", "b", "Kd2"), node("d", "c", "Kd6"), node("e", "d", "Kd3")];

export function sideline(transcript = NUMBERED, parent: string | null = null, reply = "Ke2") {
  return proposal([...main, node("v1", parent, "Ke7", false), node("v2", "v1", reply)], transcript);
}

export const fakeModelOutput = (value: unknown) => Response.json({
  output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }],
});

export function fakeSecrets() {
  const values = new Map<string, string>();
  return {
    values,
    async get(name: string) { return values.get(name) ?? null; },
    async set(name: string, value: string) { values.set(name, value); },
    async delete(name: string) { values.delete(name); },
  };
}
