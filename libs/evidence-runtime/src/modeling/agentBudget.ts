import type {
  PiModelingGeneration,
  PiModelingGenerationResult,
} from '@evidence/agent';

export interface ModelingGenerationLimits {
  inputTokens: number;
  outputTokens: number;
  generations: number;
}

export const DEFAULT_MODELING_TURN_LIMITS: Readonly<ModelingGenerationLimits> =
  Object.freeze({
    inputTokens: 64_000,
    outputTokens: 8_000,
    generations: 8,
  });
const taskDefaults: Readonly<ModelingGenerationLimits> = Object.freeze({
  inputTokens: 256_000,
  outputTokens: 32_000,
  generations: 32,
});
export const ModelingContextTargets = Object.freeze({
  instructions: 1500,
  tools: 2000,
  state: 1000,
  model: 4000,
  user: 2000,
  guide: 3000,
});
const contextTarget = Object.values(ModelingContextTargets).reduce(
  (sum, n) => sum + n,
  0,
);
const outputReserve = 2000;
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
export type ModelingBudgetOverride =
  | 'extended_model_scope'
  | 'larger_evidence_slice';

export interface ModelingTurnBudget {
  before(request: PiModelingGeneration): {
    output: number;
    pause?: ModelingBudgetPause;
  };
  finish(result: PiModelingGenerationResult): void;
  usage(): ModelingGenerationLimits;
}

export class ModelingBudget {
  private readonly task: Counter = emptyCounter();
  private readonly limit: ModelingGenerationLimits;
  private readonly calibration = new Map<string, number>();

  constructor(limit: ModelingGenerationLimits = taskDefaults) {
    if (Object.values(limit).some((n) => !Number.isSafeInteger(n) || n < 0))
      throw Error('modeling.budget_invalid');
    this.limit = { ...limit };
  }

  turn(
    host: ModelingGenerationLimits,
    override?: ModelingBudgetOverride,
  ): ModelingTurnBudget {
    const used = emptyCounter();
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
        const input = Math.ceil(raw * (this.calibration.get(model) ?? 1));
        const turnOutput = host.outputTokens - used.outputTokens;
        const taskOutput = this.limit.outputTokens - this.task.outputTokens;
        if (
          this.task.generations >= this.limit.generations ||
          input + this.task.inputTokens > this.limit.inputTokens ||
          taskOutput <= 0
        )
          return { output: 0, pause: 'task_budget' };
        if (
          used.generations >= host.generations ||
          input + used.inputTokens > host.inputTokens ||
          turnOutput <= 0
        )
          return { output: 0, pause: 'turn_budget' };
        const room = request.contextWindow - input;
        if (room <= 0 || (!override && input > contextTarget))
          return { output: 0, pause: 'context_budget' };
        const output = Math.min(
          outputReserve,
          request.maxOutput,
          turnOutput,
          taskOutput,
          room,
        );
        if (output <= 0) return { output: 0, pause: 'generation_budget' };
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
        const input = hasUsage && reported ? reported : active.input;
        const output =
          hasUsage && (reported || usage.output) ? usage.output : active.output;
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
      usage: () => ({ ...used }),
    };
  }
}
