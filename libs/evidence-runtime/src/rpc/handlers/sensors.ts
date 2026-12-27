import type { SessionHandlers } from '../request.js';

export const sensorHandlers = {
  'sensors.run': async (call, { params }) =>
    call.view({
      report: await call.session.runSensors(
        call.snapshot,
        params.scope,
        call.signal,
      ),
    }),
  'sensors.latest': (call) =>
    call.view({ report: call.session.latestSensors(call.snapshot.revision) }),
} satisfies Partial<SessionHandlers>;
