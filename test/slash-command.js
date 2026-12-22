'use strict';

const crypto = require('node:crypto');
const assert = require('assert');
const express = require('express');
const request = require('supertest');
const {createSlashCommand} = require('../lib/slash-command');

const SECRET = 'signing-secret';
const ADMIN_CHANNEL = 'CADMIN';
const LINK = 'https://join.slack.com/t/myorg/shared_invite/zt-abc123-DEF456';
const NOW = Date.UTC(2026, 11, 22, 12);

function sign(body, {timestamp = Math.floor(NOW / 1000), secret = SECRET} = {}) {
  const signature = `v0=${crypto.createHmac('sha256', secret).update(`v0:${timestamp}:${body}`).digest('hex')}`;
  return {'X-Slack-Request-Timestamp': String(timestamp), 'X-Slack-Signature': signature};
}

function setup({admin = true, current = {url: LINK, paused: false}, since = new Date(NOW - (3 * 86_400_000))} = {}) {
  const writes = [];
  const link = {
    writable: true,
    async set(value) {
      if (value !== 'paused' && !value.startsWith('https://join.slack.com/t/')) {
        throw new Error('That is not a https://join.slack.com/t/.../shared_invite/... link');
      }

      writes.push(value);
      return value === 'paused' ? {url: null, paused: true} : {url: value, paused: false};
    },
    since: async () => since,
  };

  const app = express();
  app.use(createSlashCommand({
    signingSecret: SECRET,
    adminChannel: ADMIN_CHANNEL,
    state: async () => current,
    link,
    isAdmin: async () => admin,
    now: () => NOW,
  }));

  return {app, writes};
}

function send(app, fields, headers) {
  const body = new URLSearchParams({
    channel_id: ADMIN_CHANNEL, user_id: 'U1', text: '', ...fields,
  }).toString();
  return request(app)
    .post('/slack/commands')
    .set('Content-Type', 'application/x-www-form-urlencoded')
    .set(headers || sign(body))
    .send(body);
}

describe('/invite-link slash command', () => {
  it('rejects a bad signature', async () => {
    const {app, writes} = setup();
    const body = new URLSearchParams({channel_id: ADMIN_CHANNEL, user_id: 'U1', text: LINK}).toString();
    await send(app, {text: LINK}, sign(body, {secret: 'wrong'})).expect(401);
    assert.deepStrictEqual(writes, []);
  });

  it('rejects an old timestamp (replay)', async () => {
    const {app} = setup();
    const body = new URLSearchParams({channel_id: ADMIN_CHANNEL, user_id: 'U1', text: LINK}).toString();
    await send(app, {text: LINK}, sign(body, {timestamp: Math.floor(NOW / 1000) - 600})).expect(401);
  });

  it('only works in the admin channel', async () => {
    const {app, writes} = setup();
    const res = await send(app, {channel_id: 'CGENERAL', text: LINK}).expect(200);
    assert.match(res.body.text, /only works in the admin channel/);
    assert.deepStrictEqual(writes, []);
  });

  it('only works for workspace admins', async () => {
    const {app, writes} = setup({admin: false});
    const res = await send(app, {text: LINK}).expect(200);
    assert.match(res.body.text, /Only workspace admins/);
    assert.deepStrictEqual(writes, []);
  });

  it('sets a new link and says so in the channel, showing only its end', async () => {
    const {app, writes} = setup();
    const res = await send(app, {text: `<${LINK}>`}).expect(200);
    assert.deepStrictEqual(writes, [LINK]);
    assert.strictEqual(res.body.response_type, 'in_channel');
    assert.match(res.body.text, /<@U1> set a new invite link \(…DEF456\)/);
    assert.ok(!res.body.text.includes(LINK));
  });

  it('pauses invites', async () => {
    const {app, writes} = setup();
    const res = await send(app, {text: 'pause'}).expect(200);
    assert.deepStrictEqual(writes, ['paused']);
    assert.match(res.body.text, /<@U1> paused invites/);
  });

  it('refuses something that is not a Slack invite link, privately', async () => {
    const {app, writes} = setup();
    const res = await send(app, {text: 'https://example.com/x'}).expect(200);
    assert.deepStrictEqual(writes, []);
    assert.strictEqual(res.body.response_type, 'ephemeral');
    assert.match(res.body.text, /^Nothing changed/);
  });

  it('reports status and age, privately', async () => {
    const {app} = setup();
    const res = await send(app, {text: 'status'}).expect(200);
    assert.strictEqual(res.body.response_type, 'ephemeral');
    assert.match(res.body.text, /open with link …DEF456, set 3 days ago/);
  });

  it('reports a pause', async () => {
    const {app} = setup({current: {url: null, paused: true}});
    const res = await send(app, {}).expect(200);
    assert.match(res.body.text, /Invites are paused, set 3 days ago/);
  });
});
