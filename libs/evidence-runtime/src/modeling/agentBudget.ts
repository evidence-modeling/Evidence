import type {
  PiModelingGeneration,
  PiModelingGenerationResult,
} from '@evidence/agent';

export interface ModelingGenerationLimits {
  inputTokens: number;
  outputTokens: number;
  generations: number;
}

type Counter = ModelingGenerationLimits;
const emptyCounter = (): Counter => ({
  inputTokens: 0,
  outputTokens: 0,
  generations: 0,
});
export type ModelingBudgetPause =
  | 'turn_budget'
  | 'task_budget'
  | 'context_budget'
  | 'generation_budget';

export interface ModelingTurnUsage {
  generations: number;
  /** Token totals are omitted if any generation did not report complete usage. */
  inputTokens?: number;
  outputTokens?: number;
}

export interface ModelingTurnBudget {
  before(request: PiModelingGeneration): {
    output: number;
    pause?: ModelingBudgetPause;
  };
  finish(result: PiModelingGenerationResult): void;
  usage(): ModelingTurnUsage;
}

function snapshotLimits(limit: ModelingGenerationLimits | undefined) {
  if (!limit) return undefined;
  if (Object.values(limit).some((n) => !Number.isSafeInteger(n) || n < 0))
    throw Error('modeling.budget_invalid');
  return { ...limit };
}

export class ModelingBudget {
  private readonly task: Counter = emptyCounter();
  private readonly limit: ModelingGenerationLimits | undefined;
  private readonly calibration = new Map<string, number>();

  constructor(limit?: ModelingGenerationLimits) {
    this.limit = snapshotLimits(limit);
  }

  turn(limits?: ModelingGenerationLimits): ModelingTurnBudget {
    const host = snapshotLimits(limits);
    const used = emptyCounter();
    let completeUsage = true;
    let active:
      | { input: number; output: number; raw: number; model: string }
      | undefined;
    return {
      before: (
        request: PiModelingGeneration,
      ): { output: number; pause?: ModelingBudgetPause } => {
        if (active) throw Error('modeling.generation_overlap');
        const raw = Object.values(request.input).reduce((sum, n) => sum + n, 0);
        if (!Number.isFinite(raw) || raw < 0)
          throw Error('modeling.estimate_invalid');
        const model = `${request.provider}:${request.modelId}`;
        const scale = this.calibration.get(model) ?? 1;
        const input = Math.ceil(raw * scale);
        const minOutput = request.minOutput ?? 1;
        const turnOutput = host
          ? host.outputTokens - used.outputTokens
          : Infinity;
        const taskOutput = this.limit
          ? this.limit.outputTokens - this.task.outputTokens
          : Infinity;
        if (
          this.limit &&
          (this.task.generations >= this.limit.generations ||
            input + this.task.inputTokens > this.limit.inputTokens ||
            taskOutput < minOutput)
        )
          return { output: 0, pause: 'task_budget' };
        if (
          host &&
          (used.generations >= host.generations ||
            input + used.inputTokens > host.inputTokens ||
            turnOutput < minOutput)
        )
          return { output: 0, pause: 'turn_budget' };
        const room = request.contextWindow - input;
        if (room < minOutput) return { output: 0, pause: 'context_budget' };
        const output = Math.min(
          request.maxOutput,
          turnOutput,
          taskOutput,
          room,
        );
        if (output < minOutput)
          return { output: 0, pause: 'generation_budget' };
        used.generations++;
        this.task.generations++;
        active = { input, output, raw, model };
        return { output };
      },
      finish: ({ usage }: PiModelingGenerationResult) => {
        if (!active) throw Error('modeling.generation_missing');
        const reported =
          usage && usage.input + usage.cacheRead + usage.cacheWrite;
        const hasUsage =
          !!usage &&
          Object.values(usage).every(
            (value) => Number.isSafeInteger(value) && value >= 0,
          );
        const measuredInput = hasUsage && !!reported;
        // Reserve conservatively for configured limits when a stream did not
        // report usage, without presenting the reservation as measured tokens.
        const input = measuredInput ? reported : active.input;
        const output = hasUsage ? usage.output : active.output;
        completeUsage &&= measuredInput;
        used.inputTokens += input;
        used.outputTokens += output;
        this.task.inputTokens += input;
        this.task.outputTokens += output;
        if (hasUsage && reported && active.raw)
          this.calibration.set(
            active.model,
            Math.max(
              this.calibration.get(active.model) ?? 1,
              reported / active.raw,
            ),
          );
        active = undefined;
      },
      usage: () =>
        completeUsage ? { ...used } : { generations: used.generations },
    };
  }
}
