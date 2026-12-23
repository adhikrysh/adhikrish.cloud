import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";

const inline=/^(image\/(jpeg|png|gif|webp|avif)|video\/(mp4|webm|quicktime|3gpp)|audio\/(mp4|mpeg|ogg|webm|wav|aac|opus|flac|x-m4a|3gpp))$/;

// Synapse sends the entire file. Skip the prefix without buffering and
// cancel the upstream read as soon as the browser's last byte arrives.
async function* slice(body:ReadableStream<Uint8Array>, start:number, end:number) {
  let offset=0;
  for await (const chunk of body) {
    const next=offset+chunk.length;
    if (next>start) yield chunk.subarray(Math.max(0,start-offset),end+1-offset);
    if (next>end) return;
    offset=next;
  }
  throw Error("Truncated media");
}

export async function serveMedia(req:IncomingMessage,res:ServerResponse,source:Response) {
  const type=source.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? "";
  const encoding=source.headers.get("content-encoding");
  const body=source.body;
  if (source.status!==200 || !body || (encoding && encoding!=="identity")) {
    res.writeHead(502).end();
    return;
  }
  if (!inline.test(type)) {
    res.writeHead(415).end();
    return;
  }
  res.setHeader("Cross-Origin-Resource-Policy","same-origin");
  res.setHeader("Content-Type",type);
  const size=Number(source.headers.get("content-length") ?? NaN);
  if (Number.isSafeInteger(size) && size>=0) {
    res.setHeader("Accept-Ranges","bytes");
    // Ignore unsupported units, multiple ranges and conditional ranges.
    const range=!req.headers["if-range"] && /^bytes=(\d*)-(\d*)$/i.exec(req.headers.range ?? "");
    if (range && (range[1] || range[2])) {
      const start=range[1] ? Number(range[1]) : Math.max(0,size-Number(range[2]));
      const end=range[1] && range[2] ? Math.min(size-1,Number(range[2])) : size-1;
      if (start>end) {
        res.writeHead(416,{"Content-Range":"bytes */"+size}).end();
        return;
      }
      res.writeHead(206,{"Content-Range":`bytes ${start}-${end}/${size}`,"Content-Length":end-start+1});
      await pipeline(slice(body,start,end),res);
      return;
    }
    res.setHeader("Content-Length",size);
  }
  await pipeline(body,res);
}
