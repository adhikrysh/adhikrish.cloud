import { Marked } from "marked";

export type Link = { id: number; title: string; name?: string };
export type Note = Link & { topic: string; body: string; revision: number; links: Link[]; backlinks: Link[]; archived: number };
const escape = (s: string) => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");

// Only emit links and images that passed URL validation. Imported HTML stays literal.
export function read(note: Note) {
  const names = new Map(note.links.map(l => [l.name!.toLowerCase(), l.id]));
  const md = new Marked({
    renderer: {
      html: ({text}) => escape(text),
      link({ href, tokens }) {
        const label = this.parser.parseInline(tokens);
        if (!/^https?:\/\//i.test(href)) return label;
        return `<a href="${escape(href)}" rel="noreferrer" target="_blank">${label}</a>`;
      },
      image({href,text}) {
        return /^https:\/\//i.test(href) ? `<img loading="lazy" referrerpolicy="no-referrer" src="${escape(href)}" alt="${escape(text)}">` : escape(text);
      }
    },
    extensions: [{
      name: "wiki", level: "inline",
      start(src) { return src.indexOf("[["); },
      tokenizer(src) {
        const match = /^\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]/.exec(src);
        if (match) return { type:"wiki",raw:match[0],target:match[1],label:match[2] };
      },
      renderer(token) {
        const name = token.target.split("#")[0].split("/").pop().trim().replace(/\.md$/i,"");
        const id = names.get(name.toLowerCase()), text = escape(token.label || name);
        return id ? `<a href="/brain/${id}">${text}</a>` : `<span class="missing">${text}</span>`;
      }
    }]
  });
  return md.parse(note.body,{async:false});
}

// Drive's preview keeps the original sharing settings. The full document link also works without third-party cookies.
export function preview(href: string) {
  const url = new URL(href);
  if (url.protocol !== "https:") return;
  const drive = url.hostname === "drive.google.com" && /^\/file\/d\/([\w-]+)\//.exec(url.pathname);
  if (drive) return "https://drive.google.com/file/d/" + drive[1] + "/preview";
  if (/\.pdf$/i.test(url.pathname)) return href;
}
