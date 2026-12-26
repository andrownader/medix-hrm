/**
 * Drive a Node (req, res) handler with a Fetch Request.
 * The caller address overwrites x-forwarded-for so it cannot be forged.
 */

function headerMap(request) {
  const headers = {};
  for (const [key, value] of request.headers.entries()) {
    headers[key.toLowerCase()] = value;
  }
  return headers;
}

function createNodeResponse() {
  const headers = {};
  let status = 200;
  const chunks = [];
  const res = {
    headersSent: false,
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
    },
    getHeader(name) {
      return headers[String(name).toLowerCase()];
    },
    writeHead(code, extra) {
      status = code;
      if (extra) {
        for (const [key, value] of Object.entries(extra)) {
          headers[String(key).toLowerCase()] = value;
        }
      }
      res.headersSent = true;
      return res;
    },
    write(chunk) {
      if (chunk != null) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      res.headersSent = true;
      return true;
    },
    end(chunk) {
      if (chunk != null) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      res.headersSent = true;
    },
  };
  return {
    res,
    toResponse() {
      const body = Buffer.concat(chunks);
      const out = new Headers();
      for (const [key, value] of Object.entries(headers)) {
        if (Array.isArray(value)) {
          for (const item of value) out.append(key, String(item));
        } else if (value != null) {
          out.set(key, String(value));
        }
      }
      return new Response(body, { status, headers: out });
    },
  };
}

export async function runNodeHandler(handler, request, { ip }) {
  const url = new URL(request.url);
  const headers = headerMap(request);
  headers['x-forwarded-for'] = ip;
  if (!headers.host) headers.host = url.host;

  const body = Buffer.from(await request.arrayBuffer());
  const req = {
    method: request.method,
    url: `${url.pathname}${url.search}`,
    headers,
    socket: { encrypted: true, remoteAddress: ip },
    async *[Symbol.asyncIterator]() {
      if (body.length) yield body;
    },
  };

  const { res, toResponse } = createNodeResponse();
  await handler(req, res);
  return toResponse();
}
