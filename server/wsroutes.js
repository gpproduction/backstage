// One HTTP server, several WebSocket endpoints, routed by path on 'upgrade'.
// (Two `ws` servers attached to the same HTTP server both try to answer every upgrade,
// so each runs with noServer: true and this router hands the request to the right one.)
//
// routes: { '/ws': { wss }, '/ws/analyzer': { wss, authorize(req) → null | [status, message] } }
export function routeUpgrades(server, routes) {
  server.on('upgrade', (req, socket, head) => {
    let path;
    try { path = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '') || '/'; } catch { path = ''; }
    const route = routes[path];
    const reject = (status, message) => {
      const text = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found' }[status] || 'Error';
      socket.write(`HTTP/1.1 ${status} ${text}\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`);
      socket.destroy();
    };
    if (!route) return reject(404, 'No WebSocket here');
    const denied = route.authorize?.(req);
    if (denied) return reject(denied[0], denied[1]);
    route.wss.handleUpgrade(req, socket, head, (ws) => route.wss.emit('connection', ws, req));
  });
}
