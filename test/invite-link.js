'use strict';

const {Buffer} = require('node:buffer');
const assert = require('assert');
const {createInviteLink, parse} = require('../lib/invite-link');

const LINK = 'https://join.slack.com/t/myorg/shared_invite/zt-abc123-DEF456';
const SECRET = 'projects/p/secrets/inviterbot-invite-url';

// A fake fetch that serves a metadata token and a secret value
function fakeFetch(values) {
  const calls = {secret: 0};
  const fetch = async url => {
    if (url.startsWith('http://metadata.google.internal/')) {
      return {ok: true, status: 200, json: async () => ({access_token: 't'})};
    }

    calls.secret++;
    const value = values.shift();
    if (value instanceof Error) {
      return {ok: false, status: 500, json: async () => ({})};
    }

    return {
      ok: true,
      status: 200,
      json: async () => ({payload: {data: Buffer.from(value).toString('base64')}}),
    };
  };

  return {fetch, calls};
}

describe('invite-link', () => {
  describe('parse()', () => {
    it('accepts a Slack shared invite link, trimming whitespace', () => {
      assert.deepStrictEqual(parse(` ${LINK}\n`), {url: LINK, paused: false, reason: null});
    });

    it('treats "paused" (any case) and empty as paused', () => {
      assert.strictEqual(parse('PAUSED').paused, true);
      assert.strictEqual(parse('').paused, true);
    });

    it('treats anything that is not a join.slack.com link as paused', () => {
      assert.strictEqual(parse('https://evil.example/t/x/shared_invite/zt-1').reason, 'invalid');
      assert.strictEqual(parse('http://join.slack.com/t/x/shared_invite/zt-1').reason, 'invalid');
    });
  });

  describe('createInviteLink()', () => {
    it('uses a fixed url when no secret is set', async () => {
      const state = await createInviteLink({url: LINK}).get();
      assert.strictEqual(state.url, LINK);
    });

    it('is paused when nothing is configured', async () => {
      const state = await createInviteLink({}).get();
      assert.strictEqual(state.paused, true);
    });

    it('reads the secret and caches it for the ttl', async () => {
      const {fetch, calls} = fakeFetch([LINK, 'paused']);
      const link = createInviteLink({secret: SECRET, fetch, ttl: 60_000});
      const first = await link.get();
      const second = await link.get();
      assert.strictEqual(first.url, LINK);
      assert.strictEqual(second.url, LINK);
      assert.strictEqual(calls.secret, 1);
    });

    it('picks up a new version once the ttl has passed', async () => {
      const {fetch} = fakeFetch([LINK, 'paused']);
      const link = createInviteLink({secret: SECRET, fetch, ttl: 0});
      const before = await link.get();
      const after = await link.get();
      assert.strictEqual(before.paused, false);
      assert.strictEqual(after.paused, true);
    });

    it('keeps the last good link if Secret Manager fails', async () => {
      const {fetch} = fakeFetch([LINK, new Error('down')]);
      const link = createInviteLink({secret: SECRET, fetch, ttl: 0});
      await link.get();
      const state = await link.get();
      assert.strictEqual(state.url, LINK);
    });

    it('writes a new link as a secret version and uses it at once', async () => {
      const posts = [];
      const fetch = async (url, init = {}) => {
        if (url.startsWith('http://metadata.google.internal/')) {
          return {ok: true, status: 200, json: async () => ({access_token: 't'})};
        }

        posts.push({url, init});
        return {ok: true, status: 200, json: async () => ({})};
      };

      const link = createInviteLink({secret: SECRET, fetch});
      await link.set(` ${LINK} `);
      const state = await link.get();

      assert.strictEqual(posts.length, 1);
      assert.strictEqual(posts[0].url, `https://secretmanager.googleapis.com/v1/${SECRET}:addVersion`);
      assert.strictEqual(posts[0].init.method, 'POST');
      const {payload} = JSON.parse(posts[0].init.body);
      assert.strictEqual(Buffer.from(payload.data, 'base64').toString('utf8'), LINK);
      assert.strictEqual(state.url, LINK);
    });

    it('refuses to write something that is not a Slack invite link', async () => {
      let calls = 0;
      const fetch = async () => {
        calls++;
        return {ok: true, status: 200, json: async () => ({})};
      };

      const link = createInviteLink({secret: SECRET, fetch});
      await assert.rejects(link.set('https://example.com/nope'), /not a https:\/\/join\.slack\.com/);
      assert.strictEqual(calls, 0);
    });

    it('cannot write when no secret is configured', async () => {
      const link = createInviteLink({url: LINK});
      assert.strictEqual(link.writable, false);
      await assert.rejects(link.set(LINK), /No invite link secret/);
    });

    it('is paused if the secret was never readable', async () => {
      const {fetch} = fakeFetch([new Error('down')]);
      const state = await createInviteLink({secret: SECRET, fetch}).get();
      assert.deepStrictEqual(state, {url: null, paused: true, reason: 'unavailable'});
    });
  });
});
