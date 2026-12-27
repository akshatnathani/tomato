import http from "node:http";
import { duplexPair, Readable } from "node:stream";

// Node's HTTP parser and serializers run on paired streams instead of TCP.
export function inProcess(server) {
  return (url, options = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        url,
        {
          ...options,
          createConnection() {
            const [client, peer] = duplexPair();
            server.emit("connection", peer);
            return client;
          },
        },
        (res) => {
          resolve(
            new Response(Readable.toWeb(res), {
              status: res.statusCode,
              headers: res.headers,
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(options.body);
    });
}
