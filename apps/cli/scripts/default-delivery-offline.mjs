import { appendFileSync } from 'node:fs';
import { Socket } from 'node:net';

Socket.prototype.connect = function denyNetwork() {
  appendFileSync(process.env.EVIDENCE_SMOKE_REQUESTS, 'outbound socket\n');
  throw new Error(
    'SMOKE_UNEXPECTED_NETWORK: local delivery attempted to connect',
  );
};
