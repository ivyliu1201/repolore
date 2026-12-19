export default {
  // Run scheduled jobs separately from HTTP requests.
  scheduled() {},
  async fetch(request, env, ctx) {
    return new Response('ok');
  }
} satisfies ExportedHandler<Env>;
