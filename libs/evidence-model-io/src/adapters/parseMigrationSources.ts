import {
  createReadStoryResolver,
  LEGACY_MODEL_STORY_TREES,
  migrateExecutionStories,
  parseLegacyModelSourceFiles,
  replaceStoryCompositions,
  issuanceFacts,
  queryPrograms,
  StorySourceProjectionError,
  type ModelSourceFile,
  type ModelSourceParseResult,
} from '@evidence/model-core';
import {
  DomainJourneyASTSchema,
  DomainStoryASTSchema,
  ReadStorySchema,
  type DomainJourneyAST,
  type DomainModelDocument,
  type DomainStoryAST,
  type ReadStoryAST,
} from '@evidence/schema';

export type HistoricalRoutes = (model: DomainModelDocument) => readonly {
  id: string;
  method: string;
  entityRef: string;
  contextRef: string;
  path: string;
  responseShape: 'item' | 'collection';
  parameterEntityRefs: Readonly<Record<string, string>>;
}[];

// The first read index named a sample *member* even for lists, and called
// all nested addresses collections. Resolve only explicit prerequisite facts.
function migrateMemberReads(
  parsed: ModelSourceParseResult,
  routes?: HistoricalRoutes,
) {
  const { document, issues, sourcePaths } = parsed;
  const resolve = createReadStoryResolver(document);
  const issueStories = issuanceFacts(document);
  const readStories = queryPrograms(document);
  const sources = new Map(document.stories.map((story) => [story.id, story]));
  let addresses: ReturnType<HistoricalRoutes> | undefined;
  for (const story of readStories) {
    const { steps } = resolve(story);
    for (const { index, source } of steps) {
      const step = story.steps[index]!;
      if (
        !step.sourceStepRef ||
        step.halRel ||
        !step.readKind.endsWith('_collection') ||
        source?.kind !== 'prerequisite' ||
        source.entityRef !== step.targetEntityRef
      )
        continue;
      const [prefix, id] = step.sourceStepRef.split('#');
      const dependency = story.prerequisites?.find(
        (p) => (p.alias ?? p.storyId) === prefix,
      );
      if (!dependency || !id) continue;
      const provider = issueStories.find((s) => s.id === dependency.storyId);
      const sample = provider?.steps.find((s) => s.id === id);
      if (!provider || sample?.workObjectRef !== step.targetEntityRef) continue;
      const fail = () =>
        issues.push({
          path: sourcePaths.get(story.id)!,
          message:
            story.id +
            '#' +
            step.id +
            ': cannot resolve a unique GET and parent for ' +
            step.sourceStepRef,
        });
      if (!routes) {
        fail();
        continue;
      }
      addresses ??= routes(document);
      const nested = step.readKind === 'contextual_collection';
      const matches = addresses.filter(
        (route) =>
          route.method === 'GET' &&
          route.contextRef === story.primaryContextRef &&
          route.entityRef === step.targetEntityRef &&
          (route.responseShape === 'collection'
            ? route.path.includes('{') === nested
            : nested && route.id.startsWith('route.read-from-')),
      );
      if (matches.length !== 1) {
        fail();
        continue;
      }
      const route = matches[0]!;
      const operation = sources.get(story.id)!.scenes[0]!.steps[index]!;
      if (operation.kind !== 'operation' || !('scope' in operation)) {
        fail();
        continue;
      }
      if (route.responseShape === 'item') {
        operation.operation = { action: 'read', cardinality: 'one' };
        operation.readKind = 'contextual_detail';
        operation.targetRef = step.sourceStepRef;
        delete operation.parentRef;
      } else if (!nested) {
        // The entire provider is already a prerequisite; it is not the list parent.
        delete operation.parentRef;
      } else {
        const owners = new Set(
          Object.entries(route.parameterEntityRefs)
            .filter(([name]) => route.path.includes('{' + name + '}'))
            .map(([, ref]) => ref),
        );
        const parents = provider.steps.filter(
          (s) =>
            owners.has(s.workObjectRef) &&
            sample.basedOn.some(
              (ref) => ref === s.id || ref === provider.id + '#' + s.id,
            ),
        );
        if (parents.length !== 1) {
          fail();
          continue;
        }
        operation.parentRef = prefix + '#' + parents[0]!.id;
      }
    }
  }
}

const historicalTrees = {
  stories: DomainStoryASTSchema,
  'read-stories': ReadStorySchema,
  journeys: DomainJourneyASTSchema,
};
type HistoricalTree = keyof typeof historicalTrees;

/** Only called for an unversioned revision during migration or rollback. The
 * partitioned reader rejects any mixture with the older independent files. */
export function parseMigrationSources(
  files: ModelSourceFile[],
  routes?: HistoricalRoutes,
): ModelSourceParseResult {
  const base: ModelSourceFile[] = [];
  const historical: { file: ModelSourceFile; tree: HistoricalTree }[] = [];
  for (const file of files) {
    const tree = file.path.split('/', 1)[0]!;
    if (LEGACY_MODEL_STORY_TREES.includes(tree))
      return parseLegacyModelSourceFiles(files);
    if (Object.hasOwn(historicalTrees, tree))
      historical.push({ file, tree: tree as HistoricalTree });
    else base.push(file);
  }
  const parsed = parseLegacyModelSourceFiles(base);
  if (!historical.length) return parsed;
  const { document, issues } = parsed;
  const sourcePaths = new Map(parsed.sourcePaths);
  const journeys: DomainJourneyAST[] = [];
  const stories: DomainStoryAST[] = [];
  const readStories: ReadStoryAST[] = [];
  for (const { file, tree } of historical) {
    const { path, content } = file;
    let raw: unknown;
    try {
      raw = JSON.parse(content);
    } catch (error) {
      issues.push({ path, message: `Invalid JSON: ${String(error)}` });
      continue;
    }
    const result = historicalTrees[tree].safeParse(raw);
    if (!result.success) {
      for (const issue of result.error.issues)
        issues.push({
          path,
          code: 'story.shape',
          message: issue.path.length
            ? `${issue.path.join('.')}: ${issue.message}`
            : issue.message,
        });
      continue;
    }
    const story = result.data;
    const previous = sourcePaths.get(story.id);
    if (previous) {
      issues.push({
        path,
        code: 'story.source.duplicate',
        message: `Duplicate id '${story.id}' also defined in ${previous}.`,
      });
      continue;
    }
    // These are compiler bookkeeping, not independent authored source. In
    // particular an owner-linked read index cannot be folded into another ID.
    if (
      story.type !== 'journey' &&
      (story.sourceOrder !== undefined ||
        'implicitKind' in story ||
        'implicitOrigin' in story ||
        'fulfillmentStoryRef' in story ||
        story.inputs?.some((input) => input.sourceId !== undefined) ||
        story.steps.some(
          (step) => step.sourceDefaults || step.sourcePosition !== undefined,
        ))
    ) {
      issues.push({
        path,
        code: 'story.shape',
        message: 'Execution index fields are not historical story sources.',
      });
      continue;
    }
    sourcePaths.set(story.id, path);
    if (story.type === 'journey') journeys.push(story);
    else if (story.type === 'read_story') readStories.push(story);
    else stories.push(story);
  }
  const result = { document, issues, sourcePaths };
  if (issues.length) return result;
  try {
    document.stories = migrateExecutionStories(document, {
      stories,
      readStories,
    });
    // Resolve presentations only after all referenced stories and inputs exist.
    replaceStoryCompositions(document, journeys);
    if (readStories.length) migrateMemberReads(result, routes);
  } catch (error) {
    if (!(error instanceof StorySourceProjectionError)) throw error;
    issues.push({
      path: sourcePaths.get(error.ownerId) ?? error.ownerId,
      code: 'story.shape',
      message: error.message,
    });
  }
  return result;
}
