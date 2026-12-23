export const brainTopics = ["ai","software","space","thoughts","work"];

// Both the directory and the visual graph use only resolved note-to-note links.
type Note = { id:number; topic:string };
type Edge = { a:number; b:number };
export type Topic = { topic:string; related:string[] };

export function directory(nodes:Note[], edges:Edge[]):Topic[] {
  const byId = new Map(nodes.map(n=>[n.id,n.topic]));
  const adjacent = new Map<string,Map<string,number>>();
  for (const topic of byId.values()) if (!adjacent.has(topic)) adjacent.set(topic,new Map());
  function connect(from:string,to:string) {
    const related = adjacent.get(from)!;
    related.set(to,(related.get(to)??0)+1);
  }
  for (const {a,b} of edges) {
    const from=byId.get(a)!, to=byId.get(b)!;
    if (from!==to) { connect(from,to); connect(to,from); }
  }
  return [...adjacent].map(([topic,links])=>({
    topic,
    related:[...links].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([name])=>name),
  }));
}

// Walk in both directions, one frontier per step. Keep the original direction in the response.
export function neighborhood<N extends {id:number}>(nodes:N[], edges:Edge[], root:number, depth:number) {
  const seen = new Set([root]);
  for (let step=0; step<depth; step++) {
    const next = edges.filter(({a,b})=>seen.has(a) || seen.has(b));
    for (const {a,b} of next) { seen.add(a); seen.add(b); }
  }
  return {nodes:nodes.filter(n=>seen.has(n.id)), edges:edges.filter(({a,b})=>seen.has(a)&&seen.has(b))};
}
