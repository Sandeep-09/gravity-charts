# Gravity Charts

Use plain browser ES modules, Canvas 2D, Node.js 24+, and node:test. Preserve existing saved chart settings and drawing formats. The live deployment is Kira at /home/hermes/projects/gravity-chart on loopback port 8791; this repository is the maintained source.

Keep market data, credentials, agent transcripts, and private reference-app research out of Git. Implement original Gravity code and branding. Do not claim full reference parity from unit tests alone; validate calculations with matched timestamps, sessions, tick sizes, and recorded inputs.

Run npm test from the repository root. Use separate feature branches and conventional commits. Changes to feeds, historical data, or broker connections must preserve existing defaults and subscriptions. Agent jobs must run outside the market-data process and must not modify the live checkout.
