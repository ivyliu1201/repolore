import { expect } from './runtime.mjs';

export async function openFeatureReading(page, name) {
  const card = page.locator('#featureCatalog').getByRole('button', { name, exact: true });
  if (await card.isVisible()) await card.click();
  await expect(page.locator('#breadcrumbs')).toContainText(name);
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
  const saved = new Map();
  await page.route('**/api/prepare', async route => {
    const body = route.request().postDataJSON();
    const { project } = await projectResponse.json();
    const pending = project.nodes.map(n => n.id).filter(id => !saved.has(id) && !body.exclude?.includes(id));
    if (body.cached_only) return route.fulfill({ json: { answers: [...saved.values()], pending, next: pending } });
    const answers = [], errors = [], attempted = pending.slice(0, 16);
    for (const node of attempted) {
      await handler({
        request: () => ({ postDataJSON: () => ({ ...body, node }) }),
        fulfill: async result => {
          if (result.status && result.status >= 400) errors.push({ node, error: result.json.error });
          else answers.push({ node, answer: { commit: body.commit, ...result.json.answer } });
        },
      });
    }
    for (const item of answers) saved.set(item.node, item);
    const next = pending.filter(id => !saved.has(id));
    await route.fulfill({ json: { answers, errors, attempted, next, pending: pending.slice(attempted.length) } });
  });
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
