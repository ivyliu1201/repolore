import { expect } from './runtime.mjs';

export async function openFeatureReading(page, name) {
  const card = page.locator('#featureCatalog').getByRole('button', { name, exact: true });
  if (await card.isVisible()) await card.click();
  await expect(page.locator('#detailTitle')).toContainText(name);
  await expect(page.locator('#featureFlow')).toBeVisible();
  return page.locator('#featureFlow .flow-ask');
}

export async function projectAction(page, selector) {
  if (!await page.locator(selector).isVisible()) await page.locator('#projectSwitchButton').click();
  await page.locator(selector).click();
}

export async function mockNodeExplanations(page, handler) {
  await page.route('**/api/explain', handler);
  // Include any nodes supplied by a scenario's project or index response.
  let projectResponse;
  page.on('response', response => {
    if (/\/api\/(project|index|select-folder)$/.test(response.url()) && response.ok()) projectResponse = response;
  });
  await page.route('**/api/explanations', async route => {
    const { commit } = route.request().postDataJSON();
    const { project } = await projectResponse.json();
    const answers = [];
    for (const { id: node } of project.nodes) {
      await handler({
        request: () => ({ postDataJSON: () => ({ commit, node }) }),
        fulfill: ({ json }) => answers.push({ node, model: null, reasoning_effort: null, provenance: 'model',
          ...json, answer: { commit, ...json.answer } }),
      });
    }
    await route.fulfill({ json: { answers, total: project.nodes.length, pending: [] } });
  });
}

export async function generateIfMissing(page, container) {
  const button = page.locator(container).getByRole('button', { name: '產生說明', exact: true });
  if (await button.isVisible()) {
    await button.click();
    await expect(page.locator('#statusLine')).not.toHaveClass(/busy/, { timeout: 300000 });
    await expect(button).toBeHidden();
  }
}

export async function selectModel(page, model, effort = '預設') {
  await page.getByRole('button', { name: '模型與推理程度', exact: true }).click();
  await page.locator('#modelOptions').getByRole('menuitem', { name: model, exact: true }).click();
  await page.locator('#effortOptions').getByRole('menuitemradio', { name: effort, exact: true }).click();
}

export async function indexedProject(page) {
  const headers = { 'X-PUA-Request': '1' };
  let { project } = await (await page.request.get('/api/project')).json();
  if (!project) ({ project } = await (await page.request.post('/api/select-folder', { data: {}, headers })).json());
  if (project.needs_index) ({ project } = await (await page.request.post('/api/index', { data: {}, headers })).json());
  return project;
}

export async function resetConversation({ request }) {
  // A page reload now restores history; independent journeys explicitly start a new conversation.
  const { project } = await (await request.get('/api/project')).json();
  if (project) {
    // Closing the previous page does not cancel an already accepted model turn.
    await expect.poll(async () => {
      const response = await request.get('/api/conversation');
      if (!response.ok()) return 'busy';
      return (await response.json()).work?.action || null;
    }, { timeout: 90000 }).toBeNull();
    const response = await request.post('/api/conversation/new', { data: {}, headers: { 'X-PUA-Request': '1' } });
    expect(response.ok()).toBe(true);
  }
}

// native.acceptance.mjs also runs against previously released Windows builds.
export async function expandGroups(page) {
  if (!await page.locator('#graphViewport').isVisible() && await page.locator('#implementationGraph > summary').isVisible()) {
    await page.locator('#implementationGraph > summary').click();
  }
  const names = await page.locator('[data-group][aria-expanded="false"]').evaluateAll(ns => ns.map(n => n.getAttribute('aria-label')));
  for (const name of names) await page.getByRole('button', { name, exact: true }).click();
}

export async function openEvidenceParents(citation) {
  const parents = citation.locator('xpath=ancestor::details');
  for (const parent of await parents.all()) {
    if (!await parent.evaluate(node => node.open)) await parent.locator(':scope > summary').click();
  }
}
