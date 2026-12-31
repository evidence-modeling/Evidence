import { fireEvent, screen, within } from '@testing-library/react';
import {
  installDesktopApi,
  projectSummary,
} from '@evidence/desktop-testing/desktopApi';
import { createDesktopFixture } from '@evidence/desktop-testing';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
import { issueScene } from '@evidence/model-core/testing';
import type { Story } from '@evidence/schema';
export { commandPatch } from '@evidence/desktop-testing/desktopApi';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

export const readyProject = (document = createDesktopFixture()) =>
  installDesktopApi({
    openResult: {
      success: true,
      project: projectSummary({ name: '桌面端夹具（Desktop Fixture）' }),
      document,
      issues: [],
    },
  });

export function copyProcurementStory(
  primary: Story,
  id: string,
  title: string,
) {
  const story = structuredClone(primary);
  story.id = id;
  story.title = title;
  const scene = issueScene(story);
  scene.title = title;
  for (const step of scene.steps)
    step.basedOn = step.basedOn.map((ref) =>
      ref.replace(`${primary.id}#`, `${id}#`),
    );
  return story;
}

export const createReadyChainStoryFixture = () => {
  const document = createDesktopStoryFixture();
  const story = document.stories[0]!;
  const [contract, request] = issueScene(story).steps;
  request!.values.expired_at = '2026-11-12T08:00:00Z';
  request!.pathParameters = {
    contractId: { stepRef: `${story.id}#${contract!.id}`, jsonpath: '$.id' },
  };
  document.stories.push({
    type: 'story',
    id: 'read.contract',
    title: '查阅采购合同',
    origin: 'authored',
    contextRef: story.contextRef,
    inputs: {},
    prerequisites: [{ storyId: story.id }],
    scenes: [
      {
        id: 'main',
        title: '查阅采购合同',
        steps: [
          {
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            id: 'detail',
            activity: 'detail',
            scope: 'authorized',
            sequence: 1,
            actorRef: contract!.actorRef,
            objectRef: contract!.objectRef,
            targetRef: `${story.id}#${contract!.id}`,
            readKind: 'canonical_detail',
          },
        ],
      },
    ],
  });
  return document;
};

export const openWorkbenchMenu = () => {
  fireEvent.keyDown(screen.getByRole('button', { name: '更多工作台操作' }), {
    key: 'Enter',
  });
  return within(screen.getByRole('menu'));
};

export const chooseWorkbenchAction = (name: string | RegExp) =>
  fireEvent.click(openWorkbenchMenu().getByRole('menuitem', { name }));

export async function showEngineering() {
  const lens = await screen.findByRole('radio', { name: '工程视角' });
  if (lens.getAttribute('aria-checked') !== 'true') fireEvent.click(lens);
  return screen.findByRole('radio', { name: '工程视角', checked: true });
}

export function expandNavigatorGroup(name: '支撑域' | '故事') {
  const toggle = screen.getByRole('button', {
    name: new RegExp(`^${name} \\d+$`),
  });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
}

export const showBusiness = () =>
  fireEvent.click(screen.getByRole('radio', { name: '业务视角' }));

export async function readyCanvas() {
  const story = await screen.findByRole('region', {
    name: '业务故事',
  });
  return screen.queryByRole('group', { name: '画布工具' }) ?? story;
}

export async function readyEngineeringCanvas() {
  await showEngineering();
  if (!screen.queryByRole('complementary', { name: '伴随四色图' }))
    chooseWorkbenchAction('展开伴随图');
  return screen.findByRole('group', { name: '画布工具' });
}

async function canvasFlow(name: RegExp) {
  await showEngineering();
  if (!screen.queryByRole('navigation', { name: '故事导航' }))
    chooseWorkbenchAction('展开流程导航');
  const drawer = within(
    await screen.findByRole('navigation', { name: '故事导航' }),
  );
  return { drawer, row: await drawer.findByRole('button', { name }) };
}

export const selectCanvasFlow = async (name = /采购履约流/) => {
  const { drawer, row } = await canvasFlow(name);
  if (row.getAttribute('aria-expanded') !== 'true') fireEvent.click(row);
  return drawer;
};

export async function drillIntoCanvasFlow(name = /采购履约流/) {
  const { row, drawer } = await canvasFlow(name);
  if (row.getAttribute('aria-expanded') !== 'true') fireEvent.click(row);
  const steps = within(await drawer.findByRole('list', { name: '故事步骤' }));
  fireEvent.click(steps.getAllByRole('button')[0]!);
}

export async function openCanvasFlowReview(name?: RegExp) {
  await drillIntoCanvasFlow(name);
  showBusiness();
}

// Requires a selected story. Use readyCanvas when testing an empty workbench.
export async function showStoryDetails() {
  const region = await screen.findByRole('region', { name: '业务故事' });
  return within(region);
}

export const selectWorkbenchTab = (
  name: 'OpenAPI 3.1 契约' | 'Bruno 黑盒验收',
) => {
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
};

export async function selectStoryTool(name: string) {
  fireEvent.keyDown(window, { key: 'k', metaKey: true });
  const dialog = within(
    await screen.findByRole('dialog', { name: '快速命令' }),
  );
  fireEvent.change(dialog.getByLabelText('搜索命令或业务对象'), {
    target: { value: name },
  });
  fireEvent.click(
    await dialog.findByRole('option', { name: new RegExp(name) }),
  );
}

export const openChainWorkbench = async () => {
  if (!screen.queryByRole('dialog', { name: '链式联调' })) {
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const commands = await screen.findByRole('dialog', { name: '快速命令' });
    fireEvent.click(
      within(commands).getByRole('option', { name: /打开链式联调/ }),
    );
  }
  return within(await screen.findByRole('dialog', { name: '链式联调' }));
};

export const findGlossary = () =>
  screen.findByRole('dialog', { name: '业务概念词典' });

export const openGlossaryList = async () => {
  const glossary = within(await findGlossary());
  fireEvent.click(glossary.getByRole('radio', { name: '列表' }));
  await glossary.findByRole('table', { name: '业务对象列表' });
  return glossary;
};

export const closeWorkbenchDialog = (name: '交付中心' | '业务概念词典') =>
  fireEvent.click(
    within(screen.getByRole('dialog', { name })).getByRole('button', {
      name: '关闭',
    }),
  );
