import { gzipSync } from "node:zlib";

/** For replies that grow with the data; Vercel refuses replies over 4.5 MB. */
export function compressed(req, res, next) {
  const plain = res.json.bind(res);
  res.json = (body) => {
    res.vary("Accept-Encoding");
    if (!req.acceptsEncodings("gzip")) return plain(body);
    res.set("Content-Encoding", "gzip").type("json");
    return res.send(gzipSync(JSON.stringify(body)));
  };
  next();
}
