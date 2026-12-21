// 仅供禁止监听端口的离线测试。保留正常模式的真实 TCP 回环验收。
// 用标准 Request/Response 承载测试网关的请求，未注册的地址一律失败。
import { Readable } from 'node:stream';

const handlers = new Map();
let nextPort = 30000;

export function createServer(handler) {
  let port;
  return {
    listen(requested, host, ready) {
      if (host !== '127.0.0.1') throw new Error('仅支持本机测试网关');
      port = requested || ++nextPort;
      handlers.set(port, handler);
      ready();
    },
    address: () => ({ port }),
    close(callback) {
      handlers.delete(port);
      callback?.();
    }
  };
}

globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const handler = handlers.get(Number(url.port));
  if (url.hostname !== '127.0.0.1' || !handler) throw new TypeError('未注册的测试地址');
  const body = await request.text();
  request.signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(request.signal.reason);
    request.signal.addEventListener('abort', abort, { once: true });
    let status = 200;
    let headers;
    const req = Object.assign(Readable.from([body]), {
      method: request.method, url: url.pathname + url.search,
      headers: Object.fromEntries(request.headers),
      socket: { destroy: () => reject(new TypeError('Failed to fetch')) }
    });
    handler(req, {
      writeHead(code, fields) { status = code; headers = fields; },
      end(data) {
        request.signal.removeEventListener('abort', abort);
        resolve(new Response(data, { status, headers }));
      }
    });
  });
};
