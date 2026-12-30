// An isolated channel avoids replacing the hub's depth or trade subscriptions.
// The disposer owns the socket, including any scheduled reconnect.
export function subscribeMbo(symbol, receive) {
  let socket, timer, closed = false, delay = 500;
  function connect() {
    const url = new URL('/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(url);
    socket.onopen = () => {
      if (closed) return socket.close();
      delay = 500;
      socket.send(JSON.stringify({ op: 'subscribe', symbol, channels: ['mbo'] }));
    };
    socket.onmessage = ({ data }) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (!closed && msg.ch === 'mbo') receive(msg);
    };
    socket.onclose = () => {
      if (closed) return;
      receive({ full: true, ready: false });
      timer = setTimeout(connect, delay);
      delay = Math.min(10000, delay * 2);
    };
  }
  connect();
  return () => {
    closed = true;
    clearTimeout(timer);
    if (socket.readyState === WebSocket.OPEN) socket.close();
  };
}

export async function requestMbo(path, params, signal) {
  const url = '/api/mbo/' + path + '?' + new URLSearchParams(params);
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { signal, cache: 'no-store' });
    if (response.ok) return response.json();
    if (response.status !== 503 || attempt >= 3) throw new Error('MBO unavailable');
    await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
    signal.throwIfAborted();
  }
}
