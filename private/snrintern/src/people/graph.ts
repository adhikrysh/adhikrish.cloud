// The graph as it travels: the worker writes it (src/refs.ts), the agents read it, the browser draws it (main.tsx).
export type Node = { id: string; tab: string; row: number; label: string; data: Record<string, string | number | string[]> };
export type Edge = { from: string; to: string; field: string };
/** `group` names the field of the first tab that says which place its rows belong to. */
export type Graph = { tabs: { slug: string; label: string }[]; group?: string; nodes: Node[]; edges: Edge[] };
/** What the server puts in the page. */
export type Data = { today: string; hint: string; graph: Graph };
