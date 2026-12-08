export default {
  async scheduled(_controller, env) {
    if (!env.CLOUDFLARE_DEPLOY_HOOK) throw new Error('Feed refresh hook is not configured');
    const url = new URL(env.CLOUDFLARE_DEPLOY_HOOK);
    if (url.protocol !== 'https:' || url.hostname !== 'api.cloudflare.com' || !url.pathname.includes('/pages/webhooks/deploy_hooks/')) {
      throw new Error('Feed refresh hook is invalid');
    }
    const response = await fetch(url.toString(), {method:'POST',redirect:'manual'});
    if (!response.ok) throw new Error(`Feed refresh request failed (${response.status})`);
    console.log('Transit IT official-feed refresh build requested');
  },
  async fetch() {
    return Response.json({service:'Transit IT daily feed refresh',cron:'5 0 * * *',timezone:'UTC'});
  }
};
