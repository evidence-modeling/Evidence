import { fireEvent, screen, within } from '@testing-library/react';
import {
  installDesktopApi,
  projectSummary,
} from '@evidence/desktop-testing/desktopApi';
import { createDesktopFixture } from '@evidence/desktop-testing';
import { createDesktopStoryFixture } from '@evidence/desktop-testing/story';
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

export const createReadyChainStoryFixture = () => {
  const document = createDesktopStoryFixture();
  const story = document.stories[0]!;
  const [contract, request] = story.steps;
  request!.values.expired_at = '2026-11-12T08:00:00Z';
  request!.pathParameters = {
    contractId: { stepRef: `${story.id}#${contract!.id}`, jsonpath: '$.id' },
  };
  document.readStories.push({
    type: 'read_story',
    id: 'read.contract',
    title: '查阅采购合同',
    origin: 'authored',
    primaryContextRef: story.primaryContextRef,
    prerequisites: [{ storyId: story.id }],
    steps: [
      {
        id: 'detail',
        sequence: 1,
        actorRef: contract!.actorRef,
        targetEntityRef: contract!.workObjectRef,
        sourceStepRef: `${story.id}#${contract!.id}`,
        readKind: 'canonical_detail',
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

export function expandNavigatorGroup(name: '领域故事' | '履约故事' | '支撑域') {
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
  if (!screen.queryByRole('complementary', { name: '业务流' }))
    chooseWorkbenchAction('展开流程导航');
  const drawer = within(screen.getByRole('complementary', { name: '业务流' }));
  expandNavigatorGroup('履约故事');
  const graph = within(
    await drawer.findByRole('region', { name: '履约详情导航' }),
  );
  return { drawer, row: await graph.findByRole('treeitem', { name }) };
}

export const selectCanvasFlow = async (name = /采购履约流/) => {
  const { drawer, row } = await canvasFlow(name);
  if (row.getAttribute('aria-selected') !== 'true') fireEvent.click(row);
  return drawer;
};

export async function drillIntoCanvasFlow(name = /采购履约流/) {
  // The initial highlight is not an explicit drill-down into the graph.
  const { row } = await canvasFlow(name);
  fireEvent.click(row);
}

export async function openCanvasFlowReview(name?: RegExp) {
  await drillIntoCanvasFlow(name);
  showBusiness();
}

// Requires a selected story. Use readyCanvas when testing an empty workbench.
export async function showStoryDetails() {
  const region = await screen.findByRole('region', { name: '业务故事' });
  const story = within(region);
  if (region.closest('[data-workbench-lens="engineering"]')) return story;
  const reading = within(
    await story.findByRole('region', { name: '业务故事复述' }),
  );
  const endRetelling = reading.queryByRole('button', { name: '结束复述' });
  if (endRetelling) fireEvent.click(endRetelling);
  return story;
}

export const selectWorkbenchTab = (
  name: 'OpenAPI 3.1 契约' | 'Bruno 黑盒验收',
) => {
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
};

export async function selectStoryTool(name: string) {
  const trigger = await screen.findByRole('button', {
    name: '故事工具',
  });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  const menu = await screen.findByRole('menu');
  fireEvent.click(within(menu).getByRole('menuitem', { name }));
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
