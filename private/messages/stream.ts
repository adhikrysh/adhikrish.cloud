import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";

const inline=/^(image\/(jpeg|png|gif|webp|avif)|video\/(mp4|webm|quicktime|3gpp)|audio\/(mp4|mpeg|ogg|webm|wav|aac|opus|flac|x-m4a|3gpp))$/;

// Let the adapter seek on disk. Ignore conditional and multipart ranges.
export function mediaRange(req:IncomingMessage) {
  if(req.headers["if-range"]) return;
  const match=/^bytes=(\d*)-(\d*)$/i.exec(req.headers.range ?? "");
  if(!match || (!match[1] && !Number(match[2])) ||
    (match[1] && match[2] && Number(match[1])>Number(match[2]))) return;
  return "bytes="+match[1]+"-"+match[2];
}

// HTTP servers can ignore Range and send the complete response.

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
  const contentRange=source.headers.get("content-range") ?? "";
  if (source.status===416) {
    await body?.cancel();
    if (/^bytes \*\/\d+$/.test(contentRange)) res.setHeader("Content-Range",contentRange);
    res.writeHead(416).end();
    return;
  }
  const partial=source.status===206 && mediaRange(req) && /^bytes \d+-\d+\/\d+$/.test(contentRange);
  if ((source.status!==200 && !partial) || !body || (encoding && encoding!=="identity")) {
    await body?.cancel();
    res.writeHead(502).end();
    return;
  }
  if (!inline.test(type)) {
    await body.cancel();
    res.writeHead(415).end();
    return;
  }
  res.setHeader("Cross-Origin-Resource-Policy","same-origin");
  res.setHeader("Content-Type",type);
  const size=Number(source.headers.get("content-length") ?? NaN);
  if (partial) {
    res.statusCode=206;
    res.setHeader("Content-Range",contentRange);
    res.setHeader("Accept-Ranges","bytes");
    if(Number.isSafeInteger(size) && size>=0) res.setHeader("Content-Length",size);
  } else if (Number.isSafeInteger(size) && size>=0) {
    res.setHeader("Accept-Ranges","bytes");
    // Ignore unsupported units, multiple ranges and conditional ranges.
    const range=!req.headers["if-range"] && /^bytes=(\d*)-(\d*)$/i.exec(req.headers.range ?? "");
    if (range && (range[1] || range[2])) {
      const start=range[1] ? Number(range[1]) : Math.max(0,size-Number(range[2]));
      const end=range[1] && range[2] ? Math.min(size-1,Number(range[2])) : size-1;
      if (start>end) {
        await body.cancel();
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
