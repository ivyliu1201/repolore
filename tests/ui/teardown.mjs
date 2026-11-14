// Close the owned fixture once the entire run ends, including failed worker restarts.
export default async function teardown() {
  const response = await fetch('http://127.0.0.1:8767/__fixture/stop', { method: 'POST' });
  if (!response.ok) throw new Error('Fixture shutdown failed: ' + response.status);
}
