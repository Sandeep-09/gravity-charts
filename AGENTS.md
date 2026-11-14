# Gravity Charts

Use plain browser ES modules, Canvas 2D, Node.js 24+, and node:test. Preserve existing saved chart settings and drawing formats. The NSE deployment is HostBRR (`ssh traderpro`) at /srv/gravity-charts, loopback 8791, with runtime data in /var/lib/gravity-charts/data. It serves NIFTY futures, NIFTY index and the F&O cash-stock universe. Kira retains its separate CME installation. This repository is the maintained source.

Keep market data, credentials, agent transcripts, and private reference-app research out of Git. Implement original Gravity code and branding. Do not claim full reference parity from unit tests alone; validate calculations with matched timestamps, sessions, tick sizes, and recorded inputs.

Run npm test from the repository root. Use separate feature branches and conventional commits. Changes to feeds, historical data, or broker connections must preserve existing defaults and subscriptions. Agent jobs must run outside the market-data process and must not modify the live checkout.
