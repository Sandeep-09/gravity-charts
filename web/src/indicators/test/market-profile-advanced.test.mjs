import test from 'node:test';
import assert from 'node:assert/strict';
import { cases } from './market-profile-cases.js';
for (const [name,run] of Object.entries(cases)) test(name,()=>run(assert.deepEqual));
