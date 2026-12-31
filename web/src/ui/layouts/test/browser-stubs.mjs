// The little of the browser that the data hub touches when it is imported.
globalThis.location ??= { protocol: 'http:', host: 'fixture', search: '', hash: '', href: 'http://fixture/' };
globalThis.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} };
globalThis.fetch = () => new Promise(() => {});
const later = globalThis.setTimeout, every = globalThis.setInterval;
globalThis.setTimeout = (...a) => { const t = later(...a); t.unref?.(); return t; };
globalThis.setInterval = (...a) => { const t = every(...a); t.unref?.(); return t; };
