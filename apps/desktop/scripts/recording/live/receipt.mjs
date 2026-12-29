const reads = new Set(['get_state', 'inspect', 'read_guide', 'rehearse']);

// The desktop may reuse a task for several turns. Only the current turn can
// prove its read/write boundary; archived Pi messages are not a save receipt.
export function summarize(events) {
  const end = events.at(-1);
  const current = events.filter(
    (e) => e.taskId === end?.taskId && e.turnId === end?.turnId,
  );
  const start = current[0];
  const calls = new Map();
  const finished = new Set();
  const tools = [];
  let paired = true;
  for (const event of current) {
    if (event.kind !== 'task.activity' || event.phase !== 'tool') continue;
    const { activityId, toolName, status, view } = event;
    if (!activityId || !toolName || finished.has(activityId)) paired = false;
    if (status === 'started') {
      if (calls.has(activityId)) paired = false;
      calls.set(activityId, event);
      continue;
    }
    const prior = calls.get(activityId);
    if (
      (event.callId ||
        prior ||
        toolName === 'execute' ||
        toolName === 'rehearse') &&
      (!prior || prior.toolName !== toolName || prior.callId !== event.callId)
    )
      paired = false;
    calls.delete(activityId);
    finished.add(activityId);
    tools.push({ name: toolName, view, error: status !== 'completed' });
  }
  const commits = current.filter((e) => e.kind === 'model.committed');
  const completed =
    start?.kind === 'task.started' &&
    end.kind === 'task.finished' &&
    end.status === 'completed' &&
    paired &&
    !calls.size &&
    !current.some((e) => e.kind === 'task.redacted');
  const complete = completed && !!end.answer?.trim();
  const saved =
    completed &&
    start.mode === 'W' &&
    end.saved &&
    commits.length === 1 &&
    commits[0].base.revision > start.base.revision &&
    commits[0].checks.every((c) => c.passed) &&
    ['persistence.reread', 'model.strict'].every((code) =>
      commits[0].checks.some((check) => check.code === code),
    );
  const onlyKnownReads =
    tools.length > 0 && tools.every((t) => reads.has(t.name));
  const successfulReads = tools.filter(
    (t) => reads.has(t.name) && !t.error,
  ).length;
  const failedReads = tools.filter((t) => reads.has(t.name) && t.error).length;
  return {
    complete,
    saved,
    tools,
    onlyKnownReads,
    successfulReads,
    failedReads,
    readOnly:
      complete &&
      start.mode === 'R' &&
      !end.saved &&
      !commits.length &&
      onlyKnownReads &&
      successfulReads > 0,
  };
}

const previous = new WeakMap();
export async function readReceipt(page) {
  const result = await page.waitForFunction(
    async (previousTurn) => {
      const prefix = 'modeling-task:';
      const key = Object.keys(sessionStorage).find((key) =>
        key.startsWith(prefix),
      );
      if (!key) return;
      const handle = key.slice(prefix.length);
      const { id: taskId } = JSON.parse(sessionStorage.getItem(key));
      const { data } = await window.evidenceAPI.projects.request(
        handle,
        'modeling.snapshot',
        { taskId },
      );
      const end = data.events.at(-1);
      if (
        data.active ||
        data.taskId !== taskId ||
        end?.kind !== 'task.finished' ||
        end.turnId === previousTurn
      )
        return;
      return data.events.filter((event) => event.turnId === end.turnId);
    },
    previous.get(page),
    { polling: 300, timeout: 300000 },
  );
  try {
    const events = await result.jsonValue();
    previous.set(page, events.at(-1).turnId);
    return summarize(events);
  } finally {
    await result.dispose();
  }
}
